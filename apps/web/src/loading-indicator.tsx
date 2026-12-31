export default function LoadingIndicator({ label = 'Loading…', className = '' }: { label?: string; className?: string }) {
  return <p className={`loading-indicator ${className}`.trim()} role="status">
    <span className="sr-only">{label}</span>
    <span className="loading-spinner" aria-hidden="true" />
  </p>;
}
