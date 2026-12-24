type Child = Node | string | null | undefined;
type Props = Record<string, string | number | boolean | null | undefined | ((event: never) => void)>;

/** Creates an element. Functions become listeners, `true` an empty attribute, `false`/`null` nothing. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (typeof value === 'function') element.addEventListener(key, value as unknown as EventListener);
        else if (value === true) element.setAttribute(key, '');
        else if (value !== false && value !== null && value !== undefined) element.setAttribute(key, String(value));
    }
    element.append(...children.filter((c): c is Node | string => c !== null && c !== undefined));
    return element;
}

const PATHS = {
    shuffle: 'M2.500 5.500h2.700c3.800 0 5.300 9 9.300 9h3M14.500 11.500l3 3-3 3M2.500 14.500h2.700c1.300 0 2.300-1 3.100-2.300M11.300 7.800c.9-1.400 1.900-2.300 3.200-2.300h3M14.500 2.500l3 3-3 3',
    copy: 'M7 7h9.500v9.500H7zM13 7V3.500H3.500V13H7',
    reset: 'M4 9.500a6.200 6.200 0 1 1 1.800 5M4 4.500v5h5',
    code: 'm7 5.500-4.500 4.500L7 14.500M13 5.500l4.500 4.500-4.500 4.500',
} as const;
export type IconName = keyof typeof PATHS;

export function icon(name: IconName) {
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('aria-hidden', 'true'); svg.classList.add('icon');
    path.setAttribute('d', PATHS[name]); svg.append(path);
    return svg;
}
