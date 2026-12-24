import { describe, expect, it } from "vitest";
import { parse } from "webidl2";
import { createEventClassifier } from "../scripts/data/classify-events.mjs";
import { readDefinitions } from "../scripts/data/web-idl-members.mjs";

const platform = parse(`
  interface EventTarget {};
  interface Node : EventTarget {};
  interface mixin GlobalEventHandlers {
    attribute EventHandler onspin;
    attribute EventHandler onfold;
    attribute EventHandler onhalt;
  };
  interface Element : Node { attribute EventHandler ontilt; };
  interface HTMLElement : Element {};
  interface HTMLKnobElement : HTMLElement {};
  interface SVGElement : Element {};
  interface Document : Node { readonly attribute Dial dial; readonly attribute Element focused; };
  HTMLElement includes GlobalEventHandlers;
  SVGElement includes GlobalEventHandlers;
  Document includes GlobalEventHandlers;
  interface Dial : EventTarget { attribute EventHandler onspin; };
  interface Desk { readonly attribute Dial lamp; readonly attribute Desk drawer; };
  [Global=Window] interface Window : EventTarget {
    readonly attribute Document document;
    readonly attribute Desk desk;
    readonly attribute Dial radio;
    attribute EventHandler onnote;
  };
  Window includes GlobalEventHandlers;
  [Global=Worker] interface WorkerScope : EventTarget {
    attribute EventHandler onnote;
    attribute EventHandler onsync;
  };
`);
const definitions = readDefinitions({ platform });

function classify(key: string, ...others: string[]) {
  return createEventClassifier(definitions, [key, ...others])(key).map((pattern) => {
    if (pattern.kind !== "event" && pattern.kind !== "instanceMember")
      throw new Error(`Unexpected pattern: ${pattern.kind}`);
    const { iface, globals = [] } = pattern;
    const name =
      pattern.kind === "event" ? `${pattern.type} on ${iface}` : `${iface}.${pattern.prop}`;
    return `${name} (${globals.join(", ")})`;
  });
}

describe("event compat keys", () => {
  it("puts the handler on the interfaces that declare it below the event's interface", () => {
    expect(classify("api.Element.spin_event")).toEqual([
      "spin on Element (document.body, document.documentElement)",
      "HTMLElement.onspin (document.body, document.documentElement)",
      "SVGElement.onspin ()",
      "spin on Document (document)",
      "Document.onspin (document)",
      "spin on Window (self, window)",
      "Window.onspin (self, window)",
    ]);
  });

  it("gives a document its own key and passes that key on to the window", () => {
    const keys = ["api.Document.spin_event", "api.Element.spin_event"];
    expect(classify(keys[0], keys[1])).toEqual([
      "spin on Document (document)",
      "Document.onspin (document)",
      "spin on Window (self, window)",
      "Window.onspin (self, window)",
    ]);
    expect(classify(keys[1], keys[0])).toEqual([
      "spin on Element (document.body, document.documentElement)",
      "HTMLElement.onspin (document.body, document.documentElement)",
      "SVGElement.onspin ()",
    ]);
  });

  it("gives the same descriptors for any order of the definitions", () => {
    const reversed = readDefinitions({ platform: [...platform].reverse() });
    for (const key of ["api.Element.spin_event", "api.Element.fold_event", "api.Window.note_event"])
      expect(createEventClassifier(reversed, [key])(key)).toEqual(
        createEventClassifier(definitions, [key])(key),
      );
  });

  it("does not move an event to a document or window that declares no handler for it", () => {
    expect(classify("api.Element.tilt_event")).toEqual([
      "tilt on Element (document.body, document.documentElement)",
      "Element.ontilt (document.body, document.documentElement)",
    ]);
    expect(classify("api.Element.hum_event")).toEqual([
      "hum on Element (document.body, document.documentElement)",
    ]);
  });

  it("prefers the key of the closest interface", () => {
    expect(classify("api.HTMLElement.fold_event", "api.HTMLKnobElement.fold_event")).toEqual([
      "fold on HTMLElement (document.body, document.documentElement)",
      "HTMLElement.onfold (document.body, document.documentElement)",
    ]);
    expect(classify("api.HTMLKnobElement.fold_event", "api.HTMLElement.fold_event")).toEqual([
      "fold on HTMLKnobElement ()",
      "HTMLKnobElement.onfold ()",
    ]);
  });

  it("lists the running scope only for an event that one kind of scope hears", () => {
    expect(classify("api.WorkerScope.sync_event")).toEqual([
      "sync on WorkerScope (self)",
      "WorkerScope.onsync (self)",
    ]);
    expect(classify("api.Window.note_event")).toEqual([
      "note on Window (window)",
      "Window.onnote (window)",
    ]);
  });

  it("finds event targets that a global exposes, but no node that can be a custom element", () => {
    expect(classify("api.Dial.spin_event")).toEqual([
      "spin on Dial (desk.lamp, document.dial, radio)",
      "Dial.onspin (desk.lamp, document.dial, radio)",
    ]);
  });
});
