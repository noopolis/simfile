import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";

import { ReplayPrimaryPane } from "./ReplayPrimaryPane.js";

const render = (activePanel: "conversation" | "map") => renderToStaticMarkup(createElement(ReplayPrimaryPane, {
  activePanel,
  conversation: createElement("p", null, "chat"),
  map: createElement("p", null, "map"),
  onSelect: () => undefined,
  overlay: createElement("aside", null, "cause card"),
}));

describe("the replay primary pane", () => {
  it("floats the cause card over the conversation", () => {
    const html = render("conversation");
    assert.match(html, /chat/u);
    assert.match(html, /<div class="stage-hud-slot stage-hud-bl"><aside>cause card<\/aside><\/div>/u);
  });

  it("leaves the map to show its own card", () => {
    const html = render("map");
    assert.match(html, /<p>map<\/p>/u);
    assert.doesNotMatch(html, /cause card/u);
  });
});
