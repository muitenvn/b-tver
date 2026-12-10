import React from 'react';

interface ToggleRowProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  children?: React.ReactNode;
  isLast?: boolean;
}

export function ToggleRow({
  id,
  label,
  description,
  checked,
  onChange,
  children,
  isLast = false,
}: ToggleRowProps) {
  return (
    <div className={`${isLast ? '' : 'border-b border-[#1e2e26]'} py-4`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <label
            htmlFor={id}
            className="block cursor-pointer text-[15px] font-semibold leading-snug text-[#e8f1ec]"
          >
            {label}
          </label>
          <p className="mt-1 text-[13px] leading-relaxed text-[#9cb0a5]">{description}</p>
        </div>

        <button
          id={id}
          type="button"
          role="switch"
          aria-checked={checked}
          onClick={() => onChange(!checked)}
          className="flex min-h-[44px] min-w-[52px] shrink-0 cursor-pointer items-center justify-end"
        >
          <span
            className={`relative inline-flex h-7 w-12 items-center rounded-full border transition-colors duration-150 ${
              checked
                ? 'border-[#27d884] bg-[#16352a]'
                : 'border-[#26382f] bg-[#142019]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 rounded-full transition-transform duration-150 ${
                checked
                  ? 'translate-x-[22px] bg-[#27d884]'
                  : 'translate-x-[3px] bg-[#789184]'
              }`}
            />
          </span>
        </button>
      </div>

      {children ? <div className="mt-3.5">{children}</div> : null}
    </div>
  );
}
