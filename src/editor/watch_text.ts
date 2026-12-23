/* Keeping tabstops valid in the plain-text editors.
 *
 * Annotation comments and text annotations hold flat text, and tabstops in
 * them are plain offsets. They are kept valid by diffing the text on every
 * input: one changed span between a common prefix and suffix, which is what a
 * keystroke produces.
 */
import { Range } from "./buffer";

type TextWatchEntry = {
	ref: WeakRef<HTMLElement>;
	text: string;
	read: () => string;
	remap: (map: (range: Range) => Range) => void;
	listener: () => void;
};

const watched = new WeakMap<HTMLElement, TextWatchEntry>();
const watchedList: TextWatchEntry[] = [];

/** Remove all `input` listeners attached by `watchText` on plugin uninstall. */
export function unwatchAllText() {
	for (const entry of watchedList) {
		const el = entry.ref.deref();
		if (!el) continue;
		el.removeEventListener("input", entry.listener);
		watched.delete(el);
	}
	watchedList.length = 0;
}

/** `read` gives the element's text, the way its buffer counts offsets. */
export function watchText(element: HTMLElement, read: () => string, remap: (map: (range: Range) => Range) => void) {
	const existing = watched.get(element);
	if (existing) {
		existing.text = read();
		existing.read = read;
		existing.remap = remap;
		return;
	}

	// Prune dead WeakRefs before adding a new entry.
	for (let i = watchedList.length - 1; i >= 0; i--) {
		if (!watchedList[i].ref.deref()) watchedList.splice(i, 1);
	}

	const entry: TextWatchEntry = {
		ref: new WeakRef(element),
		text: read(),
		read,
		remap,
		listener: () => {
			const before = entry.text;
			const after = entry.read();
			entry.text = after;
			if (before === after) return;

			let prefix = 0;
			while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
			let suffix = 0;
			while (
				suffix < before.length - prefix &&
				suffix < after.length - prefix &&
				before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
			) suffix++;

			const oldEnd = before.length - suffix;
			const newEnd = after.length - suffix;
			const delta = after.length - before.length;

			// A tabstop's start holds still and its end follows the text, so typing
			// into a placeholder grows it — including an empty one, where both ends
			// sit exactly where the text is being inserted and only the bias tells
			// them apart. Same rule as CodeMirror's `mapPos`.
			const move = (offset: number, bias: -1 | 1) => {
				if (offset < prefix) return offset;
				if (offset > oldEnd) return offset + delta;
				return bias < 0 ? prefix : newEnd;
			};
			entry.remap((range) => ({ from: move(range.from, -1), to: move(range.to, 1) }));
		},
	};

	watched.set(element, entry);
	watchedList.push(entry);
	element.addEventListener("input", entry.listener);
}
