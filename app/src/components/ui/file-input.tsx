// /app/src/components/ui/file-input.tsx

import { ChangeEvent, useId } from "react";
import clsx from "clsx";

interface FileInputProps {
  label: string;
  accept: string;
  onChange: (file: File | null) => void;
  className?: string;
}

export function FileInput({ label, accept, onChange, className }: FileInputProps) {
  const id = useId();
  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    onChange(file);
  };

  return (
    <div className={clsx("flex flex-col", className)}>
      <label htmlFor={id} className="text-sm font-medium text-brand-black mb-1">
        {label}
      </label>
      <input
        id={id}
        type="file"
        accept={accept}
        onChange={handleChange}
        className="block w-full text-sm text-brand-black
                   file:mr-4 file:py-2 file:px-4
                   file:rounded-full file:border-0
                   file:text-sm file:font-semibold
                   file:bg-brand-blue file:text-white
                   hover:file:bg-brand-black"
      />
    </div>
  );
}
