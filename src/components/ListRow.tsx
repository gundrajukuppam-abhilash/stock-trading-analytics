/** A phone-friendly row: name and detail on the left, a value and a note on the right. */
export default function ListRow({ title, sub, value, note }: { title: React.ReactNode; sub?: React.ReactNode; value?: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="list-row">
      <div className="list-main">
        <span className="list-title">{title}</span>
        {sub ? <span className="list-sub">{sub}</span> : null}
      </div>
      <div className="list-side">
        {value}
        {note ? <span className="list-sub">{note}</span> : null}
      </div>
    </div>
  );
}
