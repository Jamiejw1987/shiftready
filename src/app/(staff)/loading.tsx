// Shows the instant a tab is clicked, while the page's data loads.
// Also lets Next.js prefetch the page shell, so moving between tabs feels immediate.
export default function Loading() {
  return (
    <div className="pageload" aria-busy="true" aria-label="Loading">
      <div className="sk sk-title" />
      <div className="sk sk-bar" />
      {Array.from({ length: 8 }, (_, i) => <div key={i} className="sk sk-row" />)}
    </div>
  );
}
