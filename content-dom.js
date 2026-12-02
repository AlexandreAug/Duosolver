(() => {
  if (globalThis.DuoSolverDom) return;

  const ALLOWED_INPUT_TYPES = new Set(["text", "search", "email", "tel", "url"]);
  const NATIVE_TEXT_SELECTOR = [
    "input:not([type])",
    "input[type='text' i]",
    "input[type='search' i]",
    "input[type='email' i]",
    "input[type='tel' i]",
    "input[type='url' i]",
    "textarea"
  ].join(", ");
  const STRICT_WRITABLE_SELECTOR = `${NATIVE_TEXT_SELECTOR}, [contenteditable]:not([contenteditable='false'])`;

  function tagName(element) {
    return String(element?.tagName || "").toLocaleLowerCase();
  }

  function attribute(element, name) {
    return String(element?.getAttribute?.(name) || "").toLocaleLowerCase();
  }

  function isSensitiveInput(element) {
    return tagName(element) === "input" && attribute(element, "type") === "password";
  }

  function isNativeTextControl(element) {
    const tag = tagName(element);
    if (element?.readOnly || element?.hasAttribute?.('readonly')) return false;
    if (tag === "textarea") return !element?.disabled && attribute(element, "aria-disabled") !== "true";
    if (tag !== "input") return false;
    const type = attribute(element, "type") || "text";
    return ALLOWED_INPUT_TYPES.has(type) && !element?.disabled && attribute(element, "aria-disabled") !== "true";
  }

  function isContentEditableControl(element) {
    if (!element || element?.disabled || attribute(element, "aria-disabled") === "true") return false;
    if (!element.isContentEditable || attribute(element, 'contenteditable') === 'false') return false;
    if (element.querySelector?.('[contenteditable="false"]')) return false;
    // An explicit contenteditable="true" is an answer host even when the
    // surrounding sentence editor is also editable. Only inherited children
    // are excluded as duplicate targets.
    if (attribute(element, 'contenteditable') === 'true') return true;
    return !element.parentElement?.isContentEditable;
  }

  function isStrictWritableTarget(element) {
    return isNativeTextControl(element) || isContentEditableControl(element);
  }

  function resolveDirectWritableTarget(element) {
    if (!element) return null;
    if (isStrictWritableTarget(element)) return element;
    const nested = element.querySelector?.(STRICT_WRITABLE_SELECTOR) || null;
    return isStrictWritableTarget(nested) ? nested : null;
  }

  function isWritableContainer(element) {
    return Boolean(resolveDirectWritableTarget(element));
  }

  globalThis.DuoSolverDom = Object.freeze({
    NATIVE_TEXT_SELECTOR,
    STRICT_WRITABLE_SELECTOR,
    isSensitiveInput,
    isNativeTextControl,
    isContentEditableControl,
    isStrictWritableTarget,
    resolveDirectWritableTarget,
    isWritableContainer
  });
})();
