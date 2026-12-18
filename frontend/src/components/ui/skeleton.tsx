import * as React from 'react';
import { cn } from '../../lib/utils';

export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('motion-safe:animate-pulse rounded-md bg-slate-200/75', className)}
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

export function DashboardSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Cargando indicadores del dashboard">
      {/* Barra de filtros y pestañas */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <Skeleton className="h-9 w-44 rounded-md" />
          <Skeleton className="h-9 w-64 rounded-lg" />
        </div>
        <Skeleton className="h-9 w-72 rounded-lg" />
      </div>

      {/* 5 tarjetas KPI */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="flex flex-col justify-between rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-7 w-7 rounded-lg" />
              </div>
              <Skeleton className="mt-3 h-7 w-28" />
              <Skeleton className="mt-2 h-3 w-32" />
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-5 w-14" />
            </div>
          </div>
        ))}
      </div>

      {/* Grilla 8/4: gráfico principal + destacados */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs lg:col-span-8">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-56" />
              <Skeleton className="h-3 w-44" />
            </div>
            <Skeleton className="h-7 w-32 rounded-lg" />
          </div>
          <div className="mt-4 flex h-64 items-end gap-3 px-2 pt-6">
            {[45, 72, 58, 88, 64, 80].map((h, idx) => (
              <div key={idx} className="flex flex-1 items-end gap-1.5 h-full">
                <Skeleton className="w-1/2 rounded-t" style={{ height: `${h}%` }} />
                <Skeleton className="w-1/2 rounded-t opacity-70" style={{ height: `${Math.max(25, h - 18)}%` }} />
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs lg:col-span-4">
          <div className="space-y-1.5 pb-3 border-b border-slate-100">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3 w-40" />
          </div>
          <div className="mt-4 space-y-3.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex items-start gap-2.5">
                <Skeleton className="h-6 w-6 shrink-0 rounded-md" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-4/5" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
