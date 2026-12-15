// /app/src/components/ui/button.tsx

import { ButtonHTMLAttributes, forwardRef } from "react";
import { cn } from "@/lib/utils";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "outline";
  size?: "default" | "sm";
  fullWidth?: boolean;
}

// type defaults to "button": a Button inside a form submits only when it says so.
// cn() lets a caller's classes replace the defaults rather than clash with them.
const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "primary",
      size = "default",
      fullWidth = false,
      type = "button",
      ...props
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          "font-serif-condensed font-semibold tracking-wide",
          "transition shadow-md",
          "inline-flex items-center justify-center rounded-lg",
          "disabled:opacity-50 disabled:cursor-not-allowed",
          {
            "px-4 py-2 text-sm": size === "default",
            "px-3 py-1.5 text-sm": size === "sm",
            "bg-brand-blue text-white hover:bg-brand-black": variant === "primary",
            "bg-white text-brand-blue border border-brand-blue hover:bg-brand-gray":
              variant === "secondary",
            "border border-brand-gray text-brand-blue bg-transparent hover:bg-brand-gray/10":
              variant === "outline",
            "w-full": fullWidth,
          },
          className,
        )}
        {...props}
      />
    );
  },
);

Button.displayName = "Button";

export { Button };
