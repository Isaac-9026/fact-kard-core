import * as React from 'react';
import { cn } from '../../lib/utils';

export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-md bg-slate-200/75', className)}
      {...props}
    />
  );
}

export interface TableSkeletonProps {
  rows?: number;
  columns?: number;
  numericColumns?: number[];
}

export function TableSkeleton({
  rows = 6,
  columns = 6,
  numericColumns = [],
}: TableSkeletonProps) {
  const numSet = new Set(numericColumns);
  return (
    <div className="rounded-lg border border-slate-200/90 bg-white overflow-hidden" aria-busy="true" aria-label="Cargando registros">
      <div className="bg-slate-50 border-b border-slate-200 px-3 py-2.5 grid gap-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }).map((_, c) => (
          <Skeleton key={c} className={cn('h-3.5', numSet.has(c) ? 'ml-auto w-16' : 'w-20')} />
        ))}
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }).map((_, r) => (
          <div
            key={r}
            className="px-3 py-3 grid gap-3 items-center"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: columns }).map((_, c) => (
              <Skeleton
                key={c}
                className={cn(
                  'h-3.5',
                  numSet.has(c) ? 'ml-auto w-20' : c === 0 ? 'w-24' : 'w-full max-w-[140px]'
                )}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5" aria-busy="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-xl border border-slate-200/90 bg-white p-4 space-y-2.5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-20" />
          <Skeleton className="h-3 w-32" />
        </div>
      ))}
    </div>
  );
}
