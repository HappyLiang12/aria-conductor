import * as React from "react"
import { cn } from "cn"

export type ChoiceControlProps = Omit<React.ComponentProps<"input">, "type"> & {
  type: "checkbox" | "radio"
}

function ChoiceControl({ className, type, ...props }: ChoiceControlProps) {
  return (
    <input
      type={type}
      data-slot="choice-control"
      data-choice={type}
      className={cn(
        // Keep the platform check/radio painting; only alignment, accent,
        // focus ring and disabled treatment are shared.
        "m-0 size-4 min-h-0 min-w-0 shrink-0 accent-[hsl(var(--primary))] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { ChoiceControl }
