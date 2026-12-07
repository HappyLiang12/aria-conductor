import { Link } from 'react-router-dom';
import { buttonVariants } from '@/components/ui/button';

export default function NotFoundPage() {
  return (
    <div data-testid="not-found" className="mx-auto flex w-full max-w-lg flex-col items-start gap-3 p-6">
      {/* C3.3: the fallback is a route, so its title is the page's one h1. */}
      <h1 className="text-[26px] leading-8 font-semibold tracking-tight text-foreground">
        Page not found
      </h1>
      <p className="text-sm leading-[22px] text-muted-foreground">
        There is no view at this address.
      </p>
      <Link
        to="/"
        data-slot="button"
        className={buttonVariants({ className: 'min-h-11 md:min-h-8' })}
      >
        Back to Overview
      </Link>
    </div>
  );
}
