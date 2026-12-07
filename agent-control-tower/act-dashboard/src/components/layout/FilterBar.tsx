import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"

export interface FilterBarProps {
  label: string
  children: ReactNode
  onReset?: () => void
}

function FilterBar({ label, children, onReset }: FilterBarProps) {
  return (
    <section
      aria-label={label}
      data-slot="filter-bar"
      className="flex flex-wrap items-end gap-2"
    >
      {children}
      {onReset ? (
        <Button type="button" variant="ghost" size="sm" onClick={onReset}>
          Clear filters
        </Button>
      ) : null}
    </section>
  )
}

export { FilterBar }
