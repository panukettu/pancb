import type { ButtonHTMLAttributes, ReactNode } from "react";

import { closeDock, runCommand } from "./shell-store.ts";

interface DialogButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  action: string;
}

export function DialogButton({ action, ...props }: DialogButtonProps) {
  return (
    <button
      {...props}
      type="button"
      aria-haspopup="dialog"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (!document.activeElement?.matches("input,textarea,select")) {
          event.currentTarget.focus();
        }
        runCommand(action);
      }}
    />
  );
}

interface SheetProps {
  title: string;
  children: ReactNode;
}
interface IconProps {
  path: string;
}
export function Icon({ path }: IconProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
export function CloseIcon() {
  return <Icon path="M4 4l8 8M12 4l-8 8" />;
}
export function Sheet({ title, children }: SheetProps) {
  return (
    <aside className="sheet glass" aria-label={title}>
      <header className="sheet-head">
        <h2>{title}</h2>
        <button
          type="button"
          className="icon"
          aria-label={`Close ${title}`}
          title="Close · Esc"
          onClick={closeDock}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="sheet-body">{children}</div>
    </aside>
  );
}
