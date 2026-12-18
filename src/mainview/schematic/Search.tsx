import { useState, type KeyboardEvent } from "react";

import type { Circuit, CircuitSelection } from "./types.ts";

interface SearchProps {
  circuit: Circuit;
  onLocate: (selection: CircuitSelection) => void;
}

interface Result {
  name: string;
  detail: string;
  selection: CircuitSelection;
}

function matches({ parts, nets }: Circuit, query: string) {
  const term = query.trim().toLowerCase();
  if (!term) {
    return [];
  }
  const results: Result[] = [];
  for (const part of parts) {
    if (part.ref.toLowerCase().includes(term)) {
      results.push({ name: part.ref, detail: part.value, selection: { componentIds: [part.id] } });
    }
  }
  for (const net of nets) {
    if (net.name.toLowerCase().includes(term)) {
      results.push({
        name: net.name,
        detail: "Net",
        selection: { componentIds: [], netId: net.id },
      });
    }
  }
  return results.toSorted((a, b) => a.name.length - b.name.length);
}

interface ResultsProps {
  results: Result[];
  onChoose: (result: Result) => void;
}

function Results({ results, onChoose }: ResultsProps) {
  return (
    <div className="sc-results">
      {!results.length && <span>No matches</span>}
      {results.map((result) => (
        <button
          type="button"
          key={JSON.stringify(result.selection)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(result)}
        >
          <b>{result.name}</b>
          <small>{result.detail}</small>
        </button>
      ))}
    </div>
  );
}

function handleSearchKey(
  event: KeyboardEvent<HTMLInputElement>,
  results: Result[],
  choose: ResultsProps["onChoose"],
) {
  event.stopPropagation();
  if (event.key === "Escape") {
    event.currentTarget.blur();
  }
  if (event.key === "Enter" && results[0]) {
    event.preventDefault();
    choose(results[0]);
  }
}

export function Search({ circuit, onLocate }: SearchProps) {
  const [query, setQuery] = useState("");
  const results = matches(circuit, query);
  const handleChoose = (result: Result) => {
    setQuery("");
    onLocate(result.selection);
  };
  return (
    <div
      className="sc-search"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setQuery("");
        }
      }}
    >
      <input
        type="search"
        value={query}
        aria-label="Search schematic"
        placeholder="Ref or net"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => handleSearchKey(event, results, handleChoose)}
      />
      {query.trim() && <Results results={results} onChoose={handleChoose} />}
    </div>
  );
}
