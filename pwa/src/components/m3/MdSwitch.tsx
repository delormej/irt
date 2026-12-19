import { CheckIcon } from './Icons';

interface MdSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  ariaLabel?: string;
  disabled?: boolean;
  title?: string;
}

export function MdSwitch({
  checked,
  onChange,
  label,
  ariaLabel,
  disabled = false,
  title,
}: MdSwitchProps) {
  return (
    <label
      className={`md-switch-label ${disabled ? 'disabled' : ''}`}
      title={title}
      style={label ? undefined : { gap: 0 }}
    >
      <span className="md-switch">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          aria-label={ariaLabel}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="md-switch-track">
          <span className="md-switch-thumb">{checked ? <CheckIcon size={14} /> : null}</span>
        </span>
      </span>
      {label ? <span>{label}</span> : null}
    </label>
  );
}
