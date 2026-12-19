"""ANT+ USB transport wrapper built on openant."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Callable

from openant.base.message import Message
from openant.easy.channel import Channel
from openant.easy.exception import TransferFailedException
from openant.easy.node import Node

from .protocol import (
    ANTPLUS_NETWORK_KEY,
    FEC_CHANNEL_PERIOD,
    FEC_DEVICE_TYPE,
    FEC_RF_FREQ,
)


@dataclass(frozen=True)
class DiscoveredDevice:
    device_id: int
    device_type: int
    transmission_type: int


class AntStickError(RuntimeError):
    """Raised when the ANT+ USB stick cannot be opened or accessed."""


def _open_node() -> Node:
    try:
        node = Node()
    except Exception as exc:  # noqa: BLE001
        raise AntStickError(
            "Could not open an ANT+ USB stick. Make sure a Dynastream/Garmin "
            "ANT+ stick (0fcf:1008 or 0fcf:1009) is plugged in and your udev "
            "permissions are configured (see README.md)."
        ) from exc
    node.set_network_key(0x00, ANTPLUS_NETWORK_KEY)
    return node


def scan_devices(
    duration: float = 8.0,
    device_types: tuple[int, ...] | None = (FEC_DEVICE_TYPE,),
    on_found: Callable[[DiscoveredDevice], None] | None = None,
) -> list[DiscoveredDevice]:
    """Scan for nearby ANT+ devices using RX scan mode."""
    node = _open_node()
    found: dict[tuple[int, int, int], DiscoveredDevice] = {}

    channel = node.new_channel(Channel.Type.UNIDIRECTIONAL_RECEIVE_ONLY)
    channel.set_id(0, 0, 0)
    channel.set_rf_freq(FEC_RF_FREQ)
    channel.enable_extended_messages(1)

    def _on_data(data: list[int]) -> None:
        if len(data) < 13:
            return
        device_id = data[9] | (data[10] << 8)
        device_type = data[11]
        trans_type = data[12]
        if device_types is not None and device_type not in device_types:
            return
        key = (device_id, device_type, trans_type)
        if key not in found:
            dev = DiscoveredDevice(device_id, device_type, trans_type)
            found[key] = dev
            if on_found:
                on_found(dev)

    channel.on_broadcast_data = _on_data
    channel.on_acknowledge_data = _on_data

    thread = threading.Thread(target=node.start, daemon=True)
    thread.start()
    try:
        channel.open_rx_scan_mode()
        time.sleep(duration)
    finally:
        try:
            channel.close()
        except Exception:  # noqa: BLE001
            pass
        node.stop()
        thread.join(timeout=2.0)

    return list(found.values())


class IrtFecClient:
    """Manages an ANT+ FE-C (0x11) slave channel to an IRT roller."""

    def __init__(
        self,
        device_id: int = 0,
        on_page: Callable[[list[int]], None] | None = None,
    ) -> None:
        self.device_id = device_id
        self.device_type = FEC_DEVICE_TYPE
        self.channel_period = FEC_CHANNEL_PERIOD
        self.on_page = on_page
        self._node: Node | None = None
        self._channel: Channel | None = None
        self._thread: threading.Thread | None = None

    def __enter__(self) -> IrtFecClient:
        self.open()
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    def open(self) -> None:
        node = _open_node()
        channel = node.new_channel(Channel.Type.BIDIRECTIONAL_RECEIVE)
        channel.set_id(self.device_id, self.device_type, 0)
        channel.set_rf_freq(FEC_RF_FREQ)
        channel.set_period(self.channel_period)
        channel.set_search_timeout(0xFF)

        def _dispatch(data: list[int]) -> None:
            if self.on_page is not None:
                self.on_page(list(data))

        channel.on_broadcast_data = _dispatch
        channel.on_acknowledge_data = _dispatch

        self._node = node
        self._channel = channel
        self._thread = threading.Thread(target=node.start, daemon=True)
        self._thread.start()
        channel.open()

    def send_acknowledged(self, payload: list[int], retries: int = 5) -> None:
        """Send an 8-byte acknowledged data packet with bounded retries."""
        if self._channel is None:
            raise RuntimeError("FE-C channel is not open")
        if len(payload) != 8:
            raise ValueError(f"ANT+ payload must be exactly 8 bytes, got {len(payload)}")

        last_err: Exception | None = None
        for _ in range(retries):
            try:
                self._channel._ant.send_acknowledged_data(self._channel.id, payload)
                self._channel.wait_for_event([Message.Code.EVENT_TRANSFER_TX_COMPLETED])
                return
            except TransferFailedException as exc:
                last_err = exc
                time.sleep(0.1)

        raise RuntimeError(
            f"ANT+ acknowledged transfer failed after {retries} attempts"
        ) from last_err

    def close(self) -> None:
        if self._channel is not None:
            try:
                self._channel.close()
            except Exception:  # noqa: BLE001
                pass
            self._channel = None
        if self._node is not None:
            try:
                self._node.stop()
            except Exception:  # noqa: BLE001
                pass
            self._node = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
