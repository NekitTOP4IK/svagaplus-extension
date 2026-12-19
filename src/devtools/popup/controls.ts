let nextId = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function uid(prefix: string): string {
  nextId += 1;
  return `svp-dt-${prefix}-${nextId}`;
}

export function toolCard(opts: { title: string; hint?: string; color: string; control: HTMLElement; stacked?: boolean }): HTMLElement {
  const card = el('div', opts.stacked ? 'svp-dt-tool svp-dt-tool--stacked' : 'svp-dt-tool');
  card.style.setProperty('--tool', opts.color);
  const copy = el('div', 'svp-dt-tool__copy');
  const title = el('div', 'svp-dt-tool__title', opts.title);
  title.id = uid('title');
  copy.append(title);
  if (opts.hint) copy.append(el('div', 'svp-dt-tool__hint', opts.hint));
  const labelled = opts.control.matches('input, select, button, [role="switch"]')
    ? opts.control
    : opts.control.querySelector('input, select, [role="switch"]');
  if (labelled && !labelled.hasAttribute('aria-label')) labelled.setAttribute('aria-labelledby', title.id);
  card.append(copy, opts.control);
  return card;
}

export function section(title: string, color: string, cards: HTMLElement[]): HTMLElement {
  const root = el('section', 'svp-dt-section');
  root.style.setProperty('--tool', color);
  const head = el('div', 'panel-head');
  head.append(el('h2', undefined, title));
  const list = el('div', 'svp-dt-section__list');
  list.append(...cards);
  root.append(head, list);
  return root;
}

export function toggle(checked: boolean, onChange: (value: boolean) => void): HTMLButtonElement {
  const node = el('button', 'svp-dt-switch');
  node.type = 'button';
  node.setAttribute('role', 'switch');
  const set = (value: boolean): void => node.setAttribute('aria-checked', String(value));
  set(checked);
  node.addEventListener('click', () => {
    const value = node.getAttribute('aria-checked') !== 'true';
    set(value);
    onChange(value);
  });
  return node;
}

export function select(
  options: Array<[value: string, label: string]>,
  value: string,
  onChange: (value: string) => void,
): HTMLSelectElement {
  const node = el('select', 'svp-dt-field svp-dt-select');
  for (const [optionValue, label] of options) {
    const option = el('option', undefined, label);
    option.value = optionValue;
    node.append(option);
  }
  node.value = value;
  node.addEventListener('change', () => onChange(node.value));
  return node;
}

export function button(label: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', 'svp-dt-button', label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

export function input(placeholder: string, value = '', type = 'text'): HTMLInputElement {
  const node = el('input', 'svp-dt-field');
  node.type = type;
  node.placeholder = placeholder;
  node.value = value;
  node.spellcheck = false;
  return node;
}

export function inputWithButton(opts: {
  placeholder: string;
  value: string;
  button: string;
  onSubmit: (value: string) => void;
}): HTMLElement {
  const row = el('form', 'svp-dt-inline');
  const field = input(opts.placeholder, opts.value);
  const submit = el('button', 'svp-dt-button', opts.button);
  submit.type = 'submit';
  row.addEventListener('submit', (event) => {
    event.preventDefault();
    opts.onSubmit(field.value.trim());
  });
  row.append(field, submit);
  return row;
}

export function row(...children: HTMLElement[]): HTMLElement {
  const node = el('div', 'svp-dt-row');
  node.append(...children);
  return node;
}

export function info(lines: string[]): HTMLPreElement {
  const node = el('pre', 'svp-dt-info');
  node.textContent = lines.join('\n');
  return node;
}

export function setInfo(node: HTMLElement, lines: string[]): void {
  node.textContent = lines.join('\n');
}
