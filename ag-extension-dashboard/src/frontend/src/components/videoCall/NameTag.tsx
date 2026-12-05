/** Who a video tile shows, in its corner; the dot is green while their camera is on. */
export function NameTag({ name, live = true }: { name: string; live?: boolean }) {
  return (
    <span className="absolute bottom-3 start-3 max-w-[70%] inline-flex items-center gap-1.5 rounded-md bg-black/60 px-2.5 py-1 text-xs font-medium text-white">
      <span className={`w-2 h-2 shrink-0 rounded-full ${live ? 'bg-emerald-400' : 'bg-slate-400'}`} aria-hidden="true" />
      <span className="truncate">{name}</span>
    </span>
  );
}
