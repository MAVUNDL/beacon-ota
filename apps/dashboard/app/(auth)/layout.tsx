import { RadioTower } from "lucide-react";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-svh flex-col items-center justify-center overflow-hidden px-4">
      <div
        aria-hidden
        className="bg-primary/25 pointer-events-none absolute top-[-12rem] left-1/2 -z-10 h-96 w-[36rem] -translate-x-1/2 rounded-full blur-3xl"
      />
      <div className="mb-8 flex items-center gap-2">
        <div className="flex size-9 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <RadioTower className="size-5" />
        </div>
        <span className="text-lg font-semibold tracking-tight">Beacon</span>
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}
