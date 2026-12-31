import './Skeleton.css';
export function Skeleton({ width, height, round = false }: { width: number | string; height: number | string; round?: boolean | undefined }) {
  return <span className="skeleton" data-round={round || undefined} style={{ width, height }} aria-hidden="true" />;
}
