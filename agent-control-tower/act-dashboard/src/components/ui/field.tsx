import { useId } from "react"
import type { ReactNode } from "react"
import { cn } from "cn"

type FieldControlProps = {
  id: string
  "aria-describedby"?: string
  "aria-invalid"?: true
}

export interface FieldProps {
  id?: string
  label: string
  description?: string
  error?: string
  children: (props: FieldControlProps) => ReactNode
}

function Field({ id, label, description, error, children }: FieldProps) {
  const generatedId = useId()
  const controlId = id ?? generatedId
  const messageId = `${controlId}-message`
  // The error replaces the helper copy; one linked message, never two.
  const message = error ?? description
  const controlProps: FieldControlProps = {
    id: controlId,
    ...(message ? { "aria-describedby": messageId } : {}),
    ...(error ? { "aria-invalid": true as const } : {}),
  }

  return (
    <div data-slot="field" className="flex flex-col gap-1.5">
      <label
        htmlFor={controlId}
        className="text-[13px] leading-5 font-medium text-foreground"
      >
        {label}
      </label>
      {children(controlProps)}
      {message ? (
        <p
          id={messageId}
          className={cn(
            "text-xs leading-[18px]",
            error ? "text-destructive" : "text-muted-foreground"
          )}
        >
          {message}
        </p>
      ) : null}
    </div>
  )
}

export { Field }
