import React from 'react';
import type { PeriodMode } from '../types/ops';

interface PeriodToggleProps {
  period: PeriodMode;
  onChange: (p: PeriodMode) => void;
  periodLabel?: string;
}

export const PeriodToggle: React.FC<PeriodToggleProps> = ({
  period,
  onChange,
  periodLabel,
}) => {
  const options: Array<{ id: PeriodMode; label: string }> = [
    { id: 'daily', label: 'Daily' },
    { id: 'weekly', label: 'Weekly' },
    { id: 'monthly', label: 'Monthly' },
  ];

  return (
    <div className="flex flex-wrap items-center gap-3">
      {periodLabel && (
        <span className="font-mono text-sm font-extrabold text-[var(--text-sub)] tabular-nums">
          {periodLabel}
        </span>
      )}
      <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-1">
        {options.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`rounded-md px-4 py-1.5 text-sm font-extrabold transition-colors whitespace-nowrap shrink-0 ${
              period === opt.id
                ? 'bg-blue-600 text-white'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
};
