/* Live rendering of `$…$`, `**bold**` and `*italic*` in text annotations —
 * the boxes "Add Text" puts on the page. See render/inline.ts for the markup.
 *
 * A comment field can hold rendered math in place of its source; a textarea
 * cannot. So the source stays in the textarea, untouched, and a mirror laid
 * exactly over it (render/textarea_mirror.ts) shows the rendered version while
 * the textarea's own text is made transparent. Nothing is ever written into
 * the textarea, so there is nothing that could be saved by mistake, and the
 * reader's hit-testing, dragging, resizing and focusing all work on the
 * textarea as before — the mirror takes no pointer events.
 *
 * While a text annotation is being edited it shows plain source, every
 * equation in it: a textarea cannot mix the two. It renders again when it
 * loses focus.
 *
 * The box is sized by the reader from the source text, so rendered math, which
 * is usually narrower and sometimes taller, will not fill it exactly. The
 * mirror lets taller math overflow rather than clip it.
 */
import { buildInline, hasInlineMarkup, parseInline } from "src/render/inline";
import { renderEquation } from "src/render/math";
import { placeMirror, TEXT_ANNOTATION } from "src/render/textarea_mirror";

type Katex = { render(tex: string, element: Element, options: object): void };

const LAYER_CLASS = "latex-suite-text-layer";
const HIDDEN_CLASS = "latex-suite-text-hidden";
const STYLE_ID = "latex-suite-text-annotations";

/* The layer is a sibling of the reader's own `.customAnnotationLayer`, not a
 * child: the reader removes anything in there it does not recognise. With
 * `display: contents` it adds no box, so a mirror is positioned against the
 * page div exactly as the textarea is.
 *
 * `:not(:focus)` is a safety net: a textarea being typed into must never be
 * invisible, whatever this script did or did not get round to. */
const STYLE = `
.${LAYER_CLASS} { display: contents; }
${TEXT_ANNOTATION}.${HIDDEN_CLASS}:not(:focus) { color: transparent !important; }
`;

/** What the reader writes when an annotation changes; `class` is left out, since we write it. */
const WATCHED_ATTRIBUTES = ["style", "data-comment", "disabled", "dir"];

/** Renders the text annotations in one PDF view document; returns the teardown. */
export function installTextAnnotationRendering(doc: Document, katex: Katex): () => void {
	const win = doc.defaultView as any;
	const mirrors = new WeakMap<HTMLTextAreaElement, HTMLElement>();
	/** The source each mirror is showing, so it is only rebuilt when that changes. */
	const shown = new WeakMap<HTMLElement, string>();

	// Only once something renders: this is attached to every view, EPUBs included.
	let style: HTMLStyleElement | null = null;
	const ensureStyle = () => {
		if (style?.isConnected) return;
		style = doc.createElement("style");
		style.id = STYLE_ID;
		style.textContent = STYLE;
		(doc.head ?? doc.documentElement).appendChild(style);
	};

	const isOurs = (node: Node | null) => !!(node as Element)?.closest?.(`.${LAYER_CLASS}`);

	function layerFor(textarea: HTMLTextAreaElement): HTMLElement | null {
		// textarea -> .customAnnotationLayer -> the page div
		const page = textarea.parentElement?.parentElement;
		if (!page) return null;
		let layer = page.querySelector(`:scope > .${LAYER_CLASS}`) as HTMLElement | null;
		if (!layer) {
			layer = doc.createElement("div");
			layer.className = LAYER_CLASS;
			page.append(layer);
		}
		return layer;
	}

	function unrender(textarea: HTMLTextAreaElement) {
		mirrors.get(textarea)?.remove();
		mirrors.delete(textarea);
		if (textarea.classList.contains(HIDDEN_CLASS)) textarea.classList.remove(HIDDEN_CLASS);
	}

	/** Bring one textarea's mirror up to date; returns the mirror, if it should have one. */
	function sync(textarea: HTMLTextAreaElement, focused = textarea === doc.activeElement): HTMLElement | null {
		const value = textarea.value;
		let mirror = mirrors.get(textarea);
		// Parsing is only needed when what the mirror shows is out of date.
		const current = mirror !== undefined && shown.get(mirror) === value;
		const nodes = focused || !textarea.isConnected || current ? null : parseInline(value);
		const wanted = !focused && textarea.isConnected && (current || hasInlineMarkup(nodes!));
		const layer = wanted ? layerFor(textarea) : null;
		if (!layer) {
			unrender(textarea);
			return null;
		}

		ensureStyle();
		if (!mirror) {
			mirror = doc.createElement("div");
			// The textarea already says all of this to a screen reader.
			mirror.setAttribute("aria-hidden", "true");
			mirrors.set(textarea, mirror);
		}
		placeMirror(mirror, textarea);
		if (nodes) {
			mirror.replaceChildren(buildInline(doc, nodes, (bounds) => renderEquation(doc, value, bounds, katex)));
			shown.set(mirror, value);
		}
		if (mirror.parentNode !== layer) layer.append(mirror);
		if (!textarea.classList.contains(HIDDEN_CLASS)) textarea.classList.add(HIDDEN_CLASS);
		return mirror;
	}

	/** Every textarea, plus any mirror whose textarea has gone. */
	function sweep() {
		const live = new Set<Element>();
		for (const textarea of Array.from(doc.querySelectorAll(TEXT_ANNOTATION)) as HTMLTextAreaElement[]) {
			const mirror = sync(textarea);
			if (mirror) live.add(mirror);
		}
		for (const mirror of Array.from(doc.querySelectorAll(`.${LAYER_CLASS} > *`))) {
			if (!live.has(mirror)) mirror.remove();
		}
	}

	function safely(fn: () => void) {
		try {
			fn();
		} catch (e) {
			console.error("latex-suite:", e);
		}
	}

	const isTextAnnotation = (el: Element) =>
		el.nodeName === "TEXTAREA" && el.classList.contains("textAnnotation");
	const isIgnoredContainer = (node: Node) => {
		if (node.nodeType !== 1) return false;
		const el = node as Element;
		return el.classList.contains("textLayer") || el.classList.contains("canvasWrapper");
	};
	const isSkippableNode = (el: Element) =>
		el.nodeName === "SPAN" ||
		el.nodeName === "CANVAS" ||
		el.nodeName === "BR" ||
		el.classList.contains("textLayer") ||
		el.classList.contains("canvasWrapper");

	/** A text annotation came or went, or something took our layer away. */
	const touchesAdded = (nodes: NodeList) => {
		for (let i = 0; i < nodes.length; i++) {
			const node = nodes[i];
			if (node.nodeType !== 1) continue;
			const el = node as Element;
			if (isTextAnnotation(el)) return true;
			if (isSkippableNode(el) || !el.firstElementChild) continue;
			if (el.querySelector(TEXT_ANNOTATION)) return true;
		}
		return false;
	};

	const REMOVED_SELECTOR = `${TEXT_ANNOTATION}, .${LAYER_CLASS}`;
	const touchesRemoved = (nodes: NodeList) => {
		for (let i = 0; i < nodes.length; i++) {
			const node = nodes[i];
			if (node.nodeType !== 1) continue;
			const el = node as Element;
			if (isTextAnnotation(el) || el.classList.contains(LAYER_CLASS)) return true;
			if (isSkippableNode(el) || !el.firstElementChild) continue;
			if (el.querySelector(REMOVED_SELECTOR)) return true;
		}
		return false;
	};

	let sweepRaf = 0;
	const cancelSweep = () => {
		if (!sweepRaf) return;
		if (win?.cancelAnimationFrame) win.cancelAnimationFrame(sweepRaf);
		else win?.clearTimeout?.(sweepRaf);
		sweepRaf = 0;
	};
	const scheduleSweep = () => {
		if (sweepRaf) return;
		const run = () => {
			sweepRaf = 0;
			safely(sweep);
		};
		if (win?.requestAnimationFrame) sweepRaf = win.requestAnimationFrame(run);
		else if (win?.setTimeout) sweepRaf = win.setTimeout(run, 0);
		else run();
	};

	/* The PDF view mutates constantly — text layers, highlights, the cursor —
	 * so unrelated records are dismissed without selector queries. Attribute
	 * updates on a text annotation sync right away so a mirror keeps up with
	 * dragging or resizing; structural sweeps coalesce to one per frame. */
	const observer = new win.MutationObserver((records: MutationRecord[]) => {
		let all = false;
		let changed: Set<HTMLTextAreaElement> | null = null;
		for (let i = 0; i < records.length; i++) {
			const record = records[i];
			if (record.type === "attributes") {
				const target = record.target;
				if (target.nodeType === 1 && isTextAnnotation(target as Element)) {
					(changed ??= new Set()).add(target as HTMLTextAreaElement);
				}
				continue;
			}
			if (all || isIgnoredContainer(record.target) || isOurs(record.target)) continue;
			if (record.addedNodes.length && touchesAdded(record.addedNodes)) all = true;
			else if (record.removedNodes.length && touchesRemoved(record.removedNodes)) all = true;
		}
		if (all) {
			scheduleSweep();
		} else if (changed && !sweepRaf) {
			safely(() => {
				for (const textarea of changed!) sync(textarea);
			});
		}
	});
	observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: WATCHED_ATTRIBUTES });

	/* Editing shows the source, and leaving shows the math again. Synchronous,
	 * so the swap happens before the browser paints either way. */
	const onFocusIn = (event: Event) => {
		const target = event.target as Element;
		if (target?.matches?.(TEXT_ANNOTATION)) safely(() => sync(target as HTMLTextAreaElement, true));
	};
	const onFocusOut = (event: Event) => {
		const target = event.target as Element;
		if (target?.matches?.(TEXT_ANNOTATION)) safely(() => sync(target as HTMLTextAreaElement, false));
	};
	doc.addEventListener("focusin", onFocusIn, true);
	doc.addEventListener("focusout", onFocusOut, true);

	safely(sweep);

	return () => {
		cancelSweep();
		observer.disconnect();
		doc.removeEventListener("focusin", onFocusIn, true);
		doc.removeEventListener("focusout", onFocusOut, true);
		for (const layer of Array.from(doc.querySelectorAll(`.${LAYER_CLASS}`))) layer.remove();
		for (const textarea of Array.from(doc.querySelectorAll(`.${HIDDEN_CLASS}`))) textarea.classList.remove(HIDDEN_CLASS);
		style?.remove();
	};
}
