/* A "bigger window" button on the annotation popup, and moving and resizing it.
 *
 * The in-page popup is 240px wide, which is fine for a sentence and cramped for
 * an equation. This adds a button to its header that blows it up in place —
 * not fullscreen, just big enough to read formulas — and back. Once enlarged it
 * covers the page, so its header drags it out of the way and a grip in its
 * corner sizes it to the formula at hand.
 *
 * Everything here works around the popup being React's: its classes are
 * rewritten on every render (the pointer side is part of `className`), so the
 * state is a data attribute React never sets; and its position is an inline
 * `transform` worked out once from its *small* size, so the enlarged popup
 * ignores it and centres itself over the document instead. The pointer arrow
 * would then point at nothing, so it goes too. Position and size ride in custom
 * properties for the same reason: React owns `style.transform` and would wipe a
 * position written there, but it never touches a property it didn't set.
 *
 * Size is held as the height of the comment field rather than of the popup, so
 * that Zotero's own layout inside the popup is left exactly as it is: the field
 * is the only part that should absorb the extra room anyway.
 *
 * Where it was put last is remembered and given to the next popup. The chrome
 * side owns the pref, as it owns every other one: this window is handed the
 * stored geometry on injection and tells it back through an event, once a
 * gesture ends rather than on every pointer move.
 *
 * Pinning is the one thing the DOM cannot do: whether the popup exists at all
 * is the reader's state, and clicking the page clears it. The reader puts its
 * instance on the window (`window._reader`, which is how Zotero's own chrome
 * reaches it) and funnels every state change through one method, so pinning
 * wraps that method and lets the popup key through unchanged while a `null`
 * would have closed it. Everything else in the update passes untouched, so the
 * click, the selection and the scroll all still happen. Both names are private
 * to the reader; if a future Zotero renames them the pin button is left out
 * rather than guessed at.
 */
const ATTR = "data-latex-suite-big";
const BUSY = "data-latex-suite-busy";
// A popup the reader put back to its own size: not to be enlarged again under them.
const RESTORED = "data-latex-suite-restored";
const DX = "--latex-suite-dx";
const DY = "--latex-suite-dy";
const W = "--latex-suite-w";
const H = "--latex-suite-h";
const BUTTON_CLASS = "latex-suite-enlarge";
const PIN_CLASS = "latex-suite-pin";
const GRIP_CLASS = "latex-suite-resize";
const STYLE_ID = "latex-suite-popup-enlarge";
const GEOMETRY_EVENT = "latex-suite:popup-geometry";
const HEADER_END = ".annotation-popup .preview header .end";
const DRAG_HANDLE = `.annotation-popup[${ATTR}] .preview header`;
// The reader state keys that hold an open popup, one per split view.
const POPUP_KEYS = ["primaryViewAnnotationPopup", "secondaryViewAnnotationPopup"];
// Never move the popup so far out that there is nothing left to grab.
const KEEP_VISIBLE = 80;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 120;
// Only used where there is no layout to measure (jsdom); the CSS defaults match.
const FALLBACK_WIDTH = 720;
const FALLBACK_HEIGHT = 320;

const STYLE = `
.annotation-popup[${ATTR}] {
	width: var(${W}, min(720px, calc(100% - 40px)));
	max-width: calc(100% - 40px);
	top: 50%;
	left: 50%;
	transform: translate(calc(-50% + var(${DX}, 0px)), calc(-50% + var(${DY}, 0px))) !important;
}
.annotation-popup[${ATTR}]::before, .annotation-popup[${ATTR}]::after { display: none; }
.annotation-popup[${ATTR}] .comment { font-size: 17px; }
.annotation-popup[${ATTR}] .comment .content {
	min-height: var(${H}, 40vh);
	max-height: var(${H}, 75vh);
	overflow: auto;
}
.annotation-popup[${ATTR}] .preview header { cursor: move; }
.annotation-popup[${BUSY}], .annotation-popup[${BUSY}] * { user-select: none; }
.${BUTTON_CLASS}, .${PIN_CLASS} {
	display: flex; align-items: center; justify-content: center;
	width: 20px; height: 20px; padding: 0; margin-inline-start: 2px;
	border: none; border-radius: 4px; background: none;
	color: var(--fill-secondary); cursor: default;
}
.${BUTTON_CLASS}:hover, .${PIN_CLASS}:hover { background: var(--fill-quinary); }
.${PIN_CLASS}[aria-pressed="true"] { color: var(--color-accent, currentColor); }
.${GRIP_CLASS} { display: none; }
.annotation-popup[${ATTR}] > .${GRIP_CLASS} {
	display: block;
	position: absolute; inset-block-end: 0; inset-inline-end: 0;
	width: 16px; height: 16px; z-index: 1;
	cursor: nwse-resize;
	background: linear-gradient(
		-45deg, transparent 2px, var(--fill-quaternary) 2px 3px,
		transparent 3px 5px, var(--fill-quaternary) 5px 6px, transparent 6px);
}
`;

// Two arrows pointing out / pointing in, as window managers draw them.
const ENLARGE = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M7 1h4v4M11 1 7 5M5 11H1V7M1 11l4-4"/></svg>`;
const RESTORE = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5H7V1M7 5l4-4M1 7h4v4M5 7l-4 4"/></svg>`;

// A pin, upright when loose and driven in at an angle when set.
const PIN = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 7.5V11M3.2 2h5.6l-.7 3 1.4 1.2v1.3H2.5V6.2L3.9 5z"/></svg>`;
const PINNED = `<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path fill="none" d="M6 7.5V11"/><path d="M3.2 2h5.6l-.7 3 1.4 1.2v1.3H2.5V6.2L3.9 5z"/></svg>`;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function update(button: HTMLElement, big: boolean) {
	const label = big ? "Restore popup size" : "Enlarge popup";
	button.innerHTML = big ? RESTORE : ENLARGE;
	button.title = label;
	button.setAttribute("aria-label", label);
	button.setAttribute("aria-pressed", String(big));
}

type Geometry = { dx: number; dy: number; w: number; h: number };

function readGeometry(json: unknown): Geometry | null {
	if (typeof json !== "string" || !json) return null;
	try {
		const parsed = JSON.parse(json);
		const ok = (v: unknown) => typeof v === "number" && isFinite(v);
		if (!parsed || !ok(parsed.dx) || !ok(parsed.dy) || !ok(parsed.w) || !ok(parsed.h)) return null;
		return { dx: parsed.dx, dy: parsed.dy, w: parsed.w, h: parsed.h };
	} catch {
		return null; // a pref edited by hand, say; the defaults are no worse
	}
}

function prop(el: HTMLElement, name: string): number {
	return parseFloat(el.style.getPropertyValue(name)) || 0;
}

/** Centred and default-sized again: the small popup places itself, and a reopened big one starts fresh. */
function reset(popup: HTMLElement) {
	[DX, DY, W, H].forEach((name) => popup.style.removeProperty(name));
}

/** Put a popup where the last one was left. */
function place(popup: HTMLElement, geometry: Geometry | null) {
	if (!geometry) return;
	popup.style.setProperty(DX, `${geometry.dx}px`);
	popup.style.setProperty(DY, `${geometry.dy}px`);
	popup.style.setProperty(W, `${geometry.w}px`);
	popup.style.setProperty(H, `${geometry.h}px`);
}

function updatePin(button: HTMLElement, pinned: boolean) {
	const label = pinned ? "Unpin popup" : "Keep popup open";
	button.innerHTML = pinned ? PINNED : PIN;
	button.title = label;
	button.setAttribute("aria-label", label);
	button.setAttribute("aria-pressed", String(pinned));
}

function addPin(doc: Document, end: Element, pin: () => boolean, toggle: () => void) {
	if (end.querySelector(`.${PIN_CLASS}`)) return;
	const button = doc.createElement("button");
	button.className = PIN_CLASS;
	button.tabIndex = -1;
	updatePin(button, pin());
	button.addEventListener("mousedown", (event) => event.preventDefault());
	button.addEventListener("click", (event) => {
		event.stopPropagation();
		toggle();
	});
	end.appendChild(button);
}

function addButton(doc: Document, end: Element, enlarge: (popup: HTMLElement, big: boolean) => void) {
	if (end.querySelector(`.${BUTTON_CLASS}`)) return;
	const popup = end.closest(".annotation-popup") as HTMLElement | null;
	if (!popup) return;

	const button = doc.createElement("button");
	button.className = BUTTON_CLASS;
	button.tabIndex = -1;
	update(button, popup.hasAttribute(ATTR));
	// Keep the caret in the comment: a button that takes focus would end the edit.
	button.addEventListener("mousedown", (event) => event.preventDefault());
	button.addEventListener("click", (event) => {
		event.stopPropagation();
		enlarge(popup, !popup.hasAttribute(ATTR));
		update(button, popup.hasAttribute(ATTR));
	});
	// Last, so it sits in the corner, past Zotero's own "…" menu.
	end.appendChild(button);
}

function addGrip(doc: Document, popup: Element) {
	if (popup.querySelector(`:scope > .${GRIP_CLASS}`)) return;
	const grip = doc.createElement("div");
	grip.className = GRIP_CLASS;
	grip.addEventListener("pointerdown", (event) => event.preventDefault());
	popup.appendChild(grip);
}

/**
 * Hold the open popup against the state update that would close it. Returns a
 * teardown, or null when this reader does not look the way pinning needs.
 */
function hookReader(win: any, pinned: () => boolean): (() => void) | null {
	const reader = win._reader;
	const original = reader?._updateState;
	if (typeof original !== "function") return null;

	const patched = function (this: any, state: any, init?: boolean) {
		if (pinned() && !init && state && typeof state === "object") {
			for (const key of POPUP_KEYS) {
				// Only a popup being taken away is refused; one being replaced,
				// by another annotation say, goes through as it is.
				if (key in state && !state[key] && reader._state?.[key]) {
					state = { ...state, [key]: reader._state[key] };
				}
			}
		}
		return original.call(this, state, init);
	};
	reader._updateState = patched;

	return () => {
		// Only our own wrapper: something else may have wrapped it since.
		if (reader._updateState === patched) reader._updateState = original;
	};
}

/**
 * `alwaysBig` is read on every popup rather than once, so the setting takes
 * effect without a reinstall. Returns a teardown that removes everything added
 * and puts every popup back.
 */
export function installPopupEnlarge(win: any, alwaysBig: () => boolean = () => false): () => void {
	const doc: Document = win.document;
	let geometry = readGeometry(win.__latexSuitePopupGeometry);

	/* Pinning. The reader is built after this script runs, so the hook waits
	 * until there is a popup to pin, which is proof enough that it is up. */
	let pinned = false;
	let unhook: (() => void) | null = null;
	// Retried rather than remembered: a reader that was not up at the first
	// popup would otherwise never get a pin button.
	const canPin = () => {
		if (!unhook) unhook = hookReader(win, () => pinned);
		return unhook !== null;
	};
	const togglePin = () => {
		pinned = !pinned;
		doc.querySelectorAll(`.${PIN_CLASS}`).forEach((b) => updatePin(b as HTMLElement, pinned));
	};

	/** Enlarge or restore, placing the popup where the last one was left. */
	const enlarge = (popup: HTMLElement, big: boolean) => {
		popup.toggleAttribute(ATTR, big);
		popup.toggleAttribute(RESTORED, !big);
		if (big) place(popup, geometry);
		else reset(popup);
	};

	const remember = (popup: HTMLElement) => {
		geometry = {
			dx: prop(popup, DX),
			dy: prop(popup, DY),
			w: popup.style.getPropertyValue(W) ? prop(popup, W) : Math.round(popup.getBoundingClientRect().width) || FALLBACK_WIDTH,
			h: popup.style.getPropertyValue(H) ? prop(popup, H)
				: Math.round(popup.querySelector(".comment .content")?.getBoundingClientRect().height ?? 0) || FALLBACK_HEIGHT,
		};
		place(popup, geometry); // a dragged popup has no size of its own yet
		doc.dispatchEvent(new win.CustomEvent(GEOMETRY_EVENT, { detail: JSON.stringify(geometry) }));
	};

	if (!doc.getElementById(STYLE_ID)) {
		const style = doc.createElement("style");
		style.id = STYLE_ID;
		style.textContent = STYLE;
		(doc.head ?? doc.documentElement).appendChild(style);
	}

	const scan = () => {
		doc.querySelectorAll(HEADER_END).forEach((end) => {
			// Pin first, so the enlarge button keeps the corner.
			if (canPin()) addPin(doc, end, () => pinned, togglePin);
			addButton(doc, end, enlarge);
		});
		doc.querySelectorAll(".annotation-popup").forEach((popup) => {
			addGrip(doc, popup);
			// Opened enlarged, unless this one has been put back by hand.
			if (alwaysBig() && !popup.hasAttribute(ATTR) && !popup.hasAttribute(RESTORED)) {
				enlarge(popup as HTMLElement, true);
				const button = popup.querySelector(`.${BUTTON_CLASS}`) as HTMLElement | null;
				if (button) update(button, true);
			}
		});
	};
	scan();

	/* Moving and resizing. One listener on the document, rather than one per
	 * header: the header is thrown away and rebuilt on every render, a handler
	 * bound to it would not be.
	 *
	 * Pointer events, not mouse events. Zotero's focus manager takes every
	 * pointerdown on the window that is not a text field or one of its own
	 * widgets and calls preventDefault() on it, to keep focus where it is; Gecko
	 * answers that by never dispatching the compatibility mousedown, mousemove
	 * and mouseup. (`click` survives, which is why the button above works.)
	 * Capturing the pointer also keeps the moves coming once the pointer is over
	 * the view's own iframe, whose events never reach this document. */
	type Gesture = {
		popup: HTMLElement;
		pointer: number;
		resize: boolean;
		moved: boolean;
		x: number; y: number;
		dx: number; dy: number;
		w: number; h: number;
	};
	let gesture: Gesture | null = null;

	const onMove = (event: PointerEvent) => {
		if (!gesture || event.pointerId !== gesture.pointer) return;
		const { popup } = gesture;
		if (!popup.isConnected || !popup.hasAttribute(ATTR)) return stop();
		event.preventDefault();
		gesture.moved = true;
		const mx = event.clientX - gesture.x;
		const my = event.clientY - gesture.y;

		if (gesture.resize) {
			// The popup grows about its centre, so half of each gain is handed
			// back as an offset — that keeps its top-left corner still and the
			// grip under the pointer.
			const w = clamp(gesture.w + mx, MIN_WIDTH, Math.max(MIN_WIDTH, win.innerWidth - 40));
			const h = clamp(gesture.h + my, MIN_HEIGHT, Math.max(MIN_HEIGHT, win.innerHeight - 160));
			popup.style.setProperty(W, `${Math.round(w)}px`);
			popup.style.setProperty(H, `${Math.round(h)}px`);
			popup.style.setProperty(DX, `${Math.round(gesture.dx + (w - gesture.w) / 2)}px`);
			popup.style.setProperty(DY, `${Math.round(gesture.dy + (h - gesture.h) / 2)}px`);
			return;
		}

		let dx = gesture.dx + mx;
		let dy = gesture.dy + my;
		// Clamp against the window, from the box the popup would land in. jsdom
		// and any other layout-less host measure zero, and then nothing is clamped.
		const { width, height } = popup.getBoundingClientRect();
		if (width && height) {
			const left = (win.innerWidth - width) / 2 + dx;
			const top = (win.innerHeight - height) / 2 + dy;
			dx += clamp(left, KEEP_VISIBLE - width, win.innerWidth - KEEP_VISIBLE) - left;
			dy += clamp(top, 0, win.innerHeight - KEEP_VISIBLE) - top;
		}
		popup.style.setProperty(DX, `${Math.round(dx)}px`);
		popup.style.setProperty(DY, `${Math.round(dy)}px`);
	};

	function stop() {
		if (!gesture) return;
		const { popup, pointer, moved } = gesture;
		if (moved && popup.isConnected && popup.hasAttribute(ATTR)) remember(popup);
		popup.removeAttribute(BUSY);
		gesture = null;
		try { popup.releasePointerCapture?.(pointer); } catch { /* already gone */ }
		doc.removeEventListener("pointermove", onMove, true);
		doc.removeEventListener("pointerup", stop, true);
		doc.removeEventListener("pointercancel", stop, true);
	}

	const onDown = (event: PointerEvent) => {
		if (event.button !== 0 || event.isPrimary === false || gesture) return;
		const target = event.target as Element | null;
		if (!target?.closest) return;

		const grip = target.closest(`.annotation-popup[${ATTR}] > .${GRIP_CLASS}`);
		// The header's own controls stay controls, and so does the comment field.
		const onControl = target.closest("button, input, textarea, a, [contenteditable]");
		const handle = grip ?? (onControl ? null : target.closest(DRAG_HANDLE));
		const popup = handle?.closest(".annotation-popup") as HTMLElement | null;
		if (!popup) return;

		event.preventDefault();
		const content = popup.querySelector(".comment .content");
		gesture = {
			popup,
			pointer: event.pointerId,
			resize: Boolean(grip),
			moved: false,
			x: event.clientX,
			y: event.clientY,
			dx: prop(popup, DX),
			dy: prop(popup, DY),
			w: popup.getBoundingClientRect().width || FALLBACK_WIDTH,
			h: content?.getBoundingClientRect().height || FALLBACK_HEIGHT,
		};
		popup.setAttribute(BUSY, "");
		try { popup.setPointerCapture?.(event.pointerId); } catch { /* no capture, moves still arrive over the popup */ }
		doc.addEventListener("pointermove", onMove, true);
		doc.addEventListener("pointerup", stop, true);
		doc.addEventListener("pointercancel", stop, true);
	};
	doc.addEventListener("pointerdown", onDown, true);

	// The popup is created, and its header recreated, whenever an annotation is
	// opened. Almost every mutation in the reader is something else, so only
	// additions are looked at, and only while a popup exists at all.
	const observer = new win.MutationObserver((mutations: MutationRecord[]) => {
		if (!mutations.some((m) => m.addedNodes.length)) return;
		if (doc.querySelector(".annotation-popup")) scan();
	});
	observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true });

	return () => {
		stop();
		unhook?.();
		doc.removeEventListener("pointerdown", onDown, true);
		observer.disconnect();
		doc.querySelectorAll(`.${BUTTON_CLASS}, .${PIN_CLASS}, .${GRIP_CLASS}`).forEach((el) => el.remove());
		doc.querySelectorAll(`[${ATTR}], [${RESTORED}]`).forEach((p) => {
			p.removeAttribute(ATTR);
			p.removeAttribute(RESTORED);
			reset(p as HTMLElement);
		});
		doc.getElementById(STYLE_ID)?.remove();
	};
}
