const TEXT_FIELD = "input,textarea,[contenteditable=true]";

function isTextField(element: Element | null | undefined): element is HTMLElement {
  return element?.matches(TEXT_FIELD) ?? false;
}

export function focusedTextField() {
  const active = globalThis.document?.activeElement;
  return isTextField(active) ? active : undefined;
}

/** Fields commit on blur. Canvas presses and menu commands do not blur them. */
export function commitPendingField() {
  const field = focusedTextField();
  field?.blur();
  return field;
}
