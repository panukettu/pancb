import { useEffect, useRef } from "react";

import { serializeBoardDocument } from "../../shared/model/index.ts";
import type { BoardDocument } from "../../types.ts";
import { download } from "../store.ts";

interface DiscardProps {
  doc: BoardDocument;
  busy: boolean;
  begin: () => void;
  cancel: () => void;
}

export function Discard({ doc, busy, begin, cancel }: DiscardProps) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelButton.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <h2>Unsaved edits in {doc.meta.name}</h2>
      <p>Starting another board will discard these edits.</p>
      <button
        type="button"
        className="key"
        onClick={() => download("board.pancb.json", serializeBoardDocument(doc))}
      >
        Download project copy
      </button>
      <div className="row">
        <button
          type="button"
          ref={cancelButton}
          className="key"
          aria-label="Cancel"
          onClick={cancel}
        >
          Cancel
        </button>
        <button type="button" className="key primary" disabled={busy} onClick={begin}>
          Discard and start
        </button>
      </div>
    </>
  );
}
