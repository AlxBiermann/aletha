// The screen of an Android device as `aletha drive mobile` reads it: the accessibility tree that
// `uiautomator dump` prints, as elements with a role and a name, and the one element a target
// means. Pure. Every text in it is the app's: it is shown quoted, never at the start of a line.
// docs/architecture/drive.md, "Mobile".

/** One element of the screen that a user can see or that a target can name. */
export interface MobileElement {
  /** `e1`, `e2`, … in the order of the screen. */
  readonly ref: string;
  readonly role: string;
  /** What names it: its accessibility id, else the hint of a text field, else its text. */
  readonly name: string;
  /** What a text field holds. */
  readonly value: string;
  /** The texts a target may name it by. */
  readonly texts: readonly string[];
  /** Its accessibility id (`contentDescription`); empty without one. */
  readonly description: string;
  readonly states: readonly string[];
  readonly enabled: boolean;
  /** How many elements of the list it is inside of. */
  readonly depth: number;
  readonly bounds: MobileBounds;
  /** What tells the same element in a later tree: its place, class, id and texts. */
  readonly key: string;
}

/** Pixels from the top left corner; `right` and `bottom` are outside. */
export interface MobileBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface MobileScreen {
  /** The app whose window is in front: a system dialog has another one than the app. */
  readonly packageName: string;
  readonly elements: readonly MobileElement[];
}

type Attributes = Readonly<Record<string, string>>;

/** A tag with its attributes; Android writes a value that holds a `"` in single quotes. */
const TAG = /\s*<(\/?)(\w+)((?:\s+[\w-]+=(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTRIBUTE = /([\w-]+)=(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decoded(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (whole, decimal, hex, name) => {
    if (typeof name === "string") return ENTITIES[name] ?? whole;
    const code = typeof hex === "string" ? Number.parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const attributesOf = (text: string): Attributes =>
  Object.fromEntries(
    [...text.matchAll(ATTRIBUTE)].map(([, name = "", double, single]) => [
      name,
      decoded(double ?? single ?? ""),
    ]),
  );

/** Classes whose name says less than the role a user would give them. */
const ROLES: Readonly<Record<string, string>> = {
  EditText: "textbox",
  AutoCompleteTextView: "textbox",
  TextView: "text",
  CheckedTextView: "text",
  ImageView: "image",
  RadioButton: "radio",
  ToggleButton: "switch",
  SeekBar: "slider",
  View: "group",
  ViewGroup: "group",
  FrameLayout: "group",
  LinearLayout: "group",
  RelativeLayout: "group",
};

/** `android.widget.CheckBox` as `checkbox`. */
function roleOf(className: string): string {
  const name = className.split(".").at(-1) ?? "";
  return ROLES[name] ?? name.replace(/^(?:AppCompat|Material)/, "").toLowerCase();
}

/** The states worth a word, as the tree names them. */
const STATES = ["checked", "selected", "focused", "password", "scrollable"] as const;

function boundsOf(text: string): MobileBounds | null {
  const numbers = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(text)?.slice(1).map(Number);
  if (numbers === undefined) return null;
  const [left = 0, top = 0, right = 0, bottom = 0] = numbers;
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

/** What `node` says about itself; a text it does not have is empty. */
function attributesIn(node: Attributes) {
  const { text = "", hint = "", class: className = "" } = node;
  const { "content-desc": description = "", "resource-id": id = "" } = node;
  return { text, hint, description, id, className, bounds: boundsOf(node.bounds ?? "") };
}

function statesOf(node: Attributes): string[] {
  const states: string[] = STATES.filter((state) => node[state] === "true");
  if (node.checkable === "true" && node.checked !== "true") states.push("not checked");
  if (node.enabled === "false") states.push("disabled");
  return states;
}

/** What `node` at `place` is to a user; null for what only lays out others, or takes no room. */
function elementOf(
  node: Attributes,
  place: string,
  ref: string,
  depth: number,
): MobileElement | null {
  const { text, hint, description, id, className, bounds } = attributesIn(node);
  const texts = [...new Set([text, description, hint].filter((entry) => entry !== ""))];
  const acts = [node.clickable, node.checkable, node["long-clickable"]].includes("true");
  if (bounds === null || (texts.length === 0 && !acts)) return null;
  const role = roleOf(className);
  const field = role === "textbox";
  return {
    ref,
    role,
    name: description || (field && hint) || text || hint,
    // An empty field shows its hint, and the tree gives that as its text.
    value: field && text !== hint ? text : "",
    texts,
    description,
    states: statesOf(node),
    enabled: node.enabled !== "false",
    depth,
    bounds,
    key: JSON.stringify([place, className, id, description, hint, text]),
  };
}

interface Tag {
  readonly closing: boolean;
  readonly empty: boolean;
  readonly attributes: string;
}

/** Every tag of `xml` from the root to its end; null when anything else is between them. */
function tagsOf(xml: string): Tag[] | null {
  const tags: Tag[] = [];
  const tag = new RegExp(TAG);
  tag.lastIndex = Math.max(0, xml.indexOf("<hierarchy"));
  for (let found = tag.exec(xml); found !== null; found = tag.exec(xml)) {
    const [, slash, name, attributes = "", end] = found;
    const [closing, empty] = [slash === "/", end === "/"];
    if (name === "node") tags.push({ closing, empty, attributes });
    else if (name === "hierarchy" && (closing || empty)) return tags;
  }
  return null;
}

/**
 * The screen in `xml`, the answer of `uiautomator dump`; null when it holds no whole tree, or one
 * with a part this cannot read, since a missing element would look like one that is not there. An
 * element is what has a text, a description or a hint, or what a user can act on.
 */
export function parseMobileScreen(xml: string): MobileScreen | null {
  const tags = tagsOf(xml);
  if (tags === null) return null;
  const elements: MobileElement[] = [];
  /** Per open node: how many children it had so far, and whether it is an element itself. */
  const open: { children: number; shown: boolean }[] = [];
  let packageName = "";
  for (const { closing, empty, attributes } of tags) {
    if (closing) {
      open.pop();
      continue;
    }
    const parent = open.at(-1);
    if (parent !== undefined) parent.children += 1;
    const place = open.map(({ children }) => children).join(".");
    const depth = open.filter(({ shown }) => shown).length;
    const node = attributesOf(attributes);
    packageName ||= node.package ?? "";
    const element = elementOf(node, place, `e${String(elements.length + 1)}`, depth);
    if (element !== null) elements.push(element);
    if (!empty) open.push({ children: 0, shown: element !== null });
  }
  return { packageName, elements };
}

/** `text` in quotes on one line; what is not seen or turns the direction is spelled out. */
const quoted = (text: string): string =>
  JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (hidden) =>
    [...Array(hidden.length).keys()]
      .map((at) => `\\u${hidden.charCodeAt(at).toString(16).padStart(4, "0")}`)
      .join(""),
  );

/** `button "Count: 0"`, or `textbox "New todo": "Buy milk"`. */
export function describeElement({ role, name, value }: MobileElement): string {
  const shown = name === "" ? role : `${role} ${quoted(name)}`;
  return value === "" ? shown : `${shown}: ${quoted(value)}`;
}

/** One line per element, indented below the element it is inside of. */
export function mobileScreenLines({ elements }: MobileScreen): string[] {
  return elements.map((element) => {
    const states = element.states.map((state) => ` [${state}]`).join("");
    const other =
      element.description === "" || element.role === "textbox"
        ? ""
        : element.texts
            .filter((text) => text !== element.name)
            .map((text) => ` ${quoted(text)}`)
            .join("");
    return `${"  ".repeat(element.depth)}- ${describeElement(element)}${other}${states} [ref=${element.ref}]`;
  });
}

/** What a target means: a ref of the last snapshot, an accessibility id, or a text. */
export type MobileTarget =
  | { readonly by: "ref"; readonly ref: string }
  | { readonly by: "id" | "text"; readonly text: string };

/** `e3`, `id=<accessibility id>`, `text=<text>`, or a text as it is; null for an empty one. */
export function parseMobileTarget(target: string): MobileTarget | null {
  if (/^e[1-9]\d*$/.test(target)) return { by: "ref", ref: target };
  const [, kind, given] = /^(id|text)=([\s\S]*)$/.exec(target) ?? [];
  const text = given ?? target;
  if (text.trim() === "") return null;
  return { by: kind === "id" ? "id" : "text", text };
}

/** The keys of the refs the last snapshot printed. */
export type MobileRefs = Readonly<Record<string, string>>;

/** The element a target means, or why there is none; `later`: it may still appear. */
export type MobileMatch =
  { readonly element: MobileElement } | { readonly problem: string; readonly later: boolean };

const SNAPSHOT = "take a new snapshot and use a ref from it";

function byRef(ref: string, { elements }: MobileScreen, refs: MobileRefs): MobileMatch {
  const key = refs[ref];
  if (key === undefined) {
    return {
      problem: `no ref ${ref} in the last snapshot of this session; ${SNAPSHOT}`,
      later: false,
    };
  }
  const element = elements.find((candidate) => candidate.key === key);
  if (element !== undefined) return { element };
  return {
    problem: `the screen changed since the snapshot that gave ${ref}; ${SNAPSHOT}`,
    later: false,
  };
}

/** Finds what `target` means on `screen`: exactly one element, compared as whole texts. */
export function findMobileElement(
  target: MobileTarget,
  screen: MobileScreen,
  refs: MobileRefs,
): MobileMatch {
  if (target.by === "ref") return byRef(target.ref, screen, refs);
  const { by, text } = target;
  const found = screen.elements.filter(({ texts, description }) =>
    by === "id" ? description === text : texts.includes(text),
  );
  const [element, ...more] = found;
  const named = `${by === "id" ? "accessibility id" : "text"} ${quoted(text)}`;
  if (element === undefined) {
    const front = screen.elements.slice(0, 3).map(describeElement).join(", ");
    return {
      problem: `nothing with the ${named} on the screen of ${screen.packageName || "no app"}, which starts with ${front || "nothing"}`,
      later: true,
    };
  }
  if (more.length === 0) return { element };
  const all = found.map(describeElement).join(", ");
  return {
    problem: `the ${named} names ${String(found.length)} elements: ${all}; ${SNAPSHOT}`,
    later: false,
  };
}
