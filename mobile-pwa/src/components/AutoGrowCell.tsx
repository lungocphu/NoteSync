import React, { useLayoutEffect, useRef } from 'react';

interface AutoGrowCellProps {
  value: string;
  onChange?: (next: string) => void;
  onBlurCommit?: (next: string) => void;
  className?: string;
}

export const AutoGrowCell: React.FC<AutoGrowCellProps> = ({
  value,
  onChange,
  onBlurCommit,
  className = '',
}) => {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  };

  useLayoutEffect(() => {
    resize();
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      defaultValue={onChange ? undefined : value}
      value={onChange ? value : undefined}
      onInput={resize}
      onChange={(e) => {
        resize();
        onChange?.(e.target.value);
      }}
      onBlur={(e) => {
        if (onBlurCommit && e.target.value !== value) {
          onBlurCommit(e.target.value);
        }
      }}
      className={`block w-full min-w-[110px] resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent px-2 py-1.5 text-xs leading-snug focus:bg-blue-50/60 focus:outline-none ${className}`}
    />
  );
};
