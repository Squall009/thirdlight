/**
 * The structural DOM surfaces the host's overlays write (the project UI
 * layer, the shell, the pause panel, the debug console) — real DOM nodes
 * satisfy them; Node tests inject fakes. Text goes through `textContent`
 * only: project strings are never HTML.
 */

/** The minimal structural node surface the host writes (real DOM nodes satisfy it). */
export interface HostDomNode {
  appendChild(child: HostDomNode): void;
  remove(): void;
  textContent: string;
  setAttribute?(name: string, value: string): void;
  addEventListener?(type: string, handler: () => void): void;
  removeEventListener?(type: string, handler: () => void): void;
}

/** A node's own style, through the CSSOM (Play's content security policy refuses style attributes and inline style elements). */
export function styleNode(node: HostDomNode, css: string): void {
  const style = (node as { style?: { cssText?: string } }).style;
  if (style !== undefined) style.cssText = css;
  else node.setAttribute?.('style', css);
}

/** The structural document surface the host reads. */
export interface HostDom {
  createElement(tag: string): HostDomNode;
  /** Where the page's focus is (a real document's; absent in a headless page). */
  readonly activeElement?: unknown;
  readonly body?: unknown;
}

/** One frame's menu edges from the input's `ui` map (navigation, submit, cancel, pause). */
export interface UiEdges {
  readonly up: boolean;
  readonly down: boolean;
  readonly left: boolean;
  readonly right: boolean;
  readonly submit: boolean;
  readonly cancel: boolean;
  readonly pause: boolean;
  /** The pad's left and top face buttons (X and Y on an Xbox pad): the pad keyboard's shift and space. */
  readonly west?: boolean;
  readonly north?: boolean;
  /** Whose edge it is, by the player's number (absent: the first player's at this machine). */
  readonly player?: number;
}

/** The earlier name of `UiEdges` (the public subpaths keep it for their consumers). */
export type FlowUiEdges = UiEdges;
