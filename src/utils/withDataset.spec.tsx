// jest.mock must physically precede the imports (Stencil's transform does
// not hoist it).

jest.mock("nanoid", () => ({ nanoid: () => "test-id" }));

// Installed before the component import: a module behind it creates an
// observer while it loads.
import { installMutationObserverFake, notifyAttributeChange } from "./testing/mutationObserver";

installMutationObserverFake();

(global as any).ResizeObserver = class {
  observe() {}
  disconnect() {}
  unobserve() {}
};

jest.mock("../context/context-protocol", () => {
  const { createStore } = require("@stencil/store");
  const { SYSTEM_STYLE_DEFAULTS } = require("../stores/componentStyles");
  const { SYSTEM_I18N_DEFAULTS } = require("../stores/internationalization");
  const { SYSTEM_RULESET_DEFAULTS } = require("../stores/ruleSets");
  const { createScopedDb } = require("../context/scopedDb");

  const mockStores = {
    db: createScopedDb(),
    datasetsMeta: createStore({}),
    componentStyles: createStore({ _system: SYSTEM_STYLE_DEFAULTS }),
    internationalization: createStore({ ...SYSTEM_I18N_DEFAULTS }),
    ruleSets: createStore({ _system: SYSTEM_RULESET_DEFAULTS }),
    scalingGroups: createStore({}),
    assets: createStore({}),
    context: createStore({ locale: "en" }),
  };

  return { getStores: () => mockStores, getOrCreateStores: () => mockStores, clearStoresCache: () => {} };
});

import { newSpecPage, SpecPage } from "@stencil/core/testing";
import { getStores } from "../context/context-protocol";
import { ChartBubble } from "../components/bn-chart-bubble/bn-chart-bubble";
import { ChartBullet } from "../components/bn-chart-bullet/bn-chart-bullet";
import { ChartScatter } from "../components/bn-chart-scatter/bn-chart-scatter";
import { Chart as ChartStructure } from "../components/bn-chart-structure/bn-chart-structure";
import { Chart as ChartTime } from "../components/bn-chart-time/bn-chart-time";
import { Table } from "../components/bn-table/bn-table";
import { Text } from "../components/bn-text/bn-text";

/** Registers rows and meta under a name and notifies its readers, in the order a `bn-dataset` does it. */
const publish = (name: string, scenario = "ac1") => {
  const stores = getStores(null);
  stores.db.db.tables[name] = { data: [{ category: "A", [scenario]: 1 }] };
  stores.db.notify(name);
  stores.datasetsMeta.set(name, { availableScenarios: [scenario] } as never);
};

const mount = (component: unknown, tag: string, attrs: string): Promise<SpecPage> =>
  // scale="none": mock-doc has no layout, so auto-scale would resolve to NaN
  newSpecPage({ components: [component], html: `<${tag} scale="none" ${attrs}></${tag}>` });

/** The table or view the inner renderer reads. */
const drawn = (page: SpecPage): string | null =>
  page.root.shadowRoot.querySelector(`${page.root.localName}-renderer`).getAttribute("tablename");

const setDatasets = async (page: SpecPage, value: string) => {
  page.root.setAttribute("datasets", value);
  notifyAttributeChange(page.root, "datasets");
  await page.waitForChanges();
};

const ignored = (page: SpecPage): string[] =>
  JSON.parse(page.root.getAttribute("has-error") ?? "[]")
    .filter((item) => item.id === "WARN_datasets_ignored" && item.type === "warning")
    .map((item) => item.message);

const XY = `x="ac1" y="ac2"`;

describe.each([
  ["bn-table", Table, ""],
  ["bn-chart-structure", ChartStructure, ""],
  ["bn-chart-time", ChartTime, ""],
  ["bn-chart-scatter", ChartScatter, XY],
  ["bn-chart-bubble", ChartBubble, `${XY} size="ac1"`],
  ["bn-chart-bullet", ChartBullet, ""],
])("%s with more than one name in datasets", (tag, component, attrs) => {
  it.each(["a", "b"])("draws the first name when %s publishes last", async (last) => {
    const [a, b] = [`${tag}-${last}-a`, `${tag}-${last}-b`];
    const page = await mount(component, tag, `${attrs} datasets="${a},${b}"`);

    (last === "a" ? [b, a] : [a, b]).forEach((name) => publish(name));
    await page.waitForChanges();

    expect(drawn(page)).toBe(a);
  });

  it("draws the first name when both were there before the component", async () => {
    publish(`${tag}-early-a`);
    publish(`${tag}-early-b`);

    const page = await mount(component, tag, `${attrs} datasets="${tag}-early-a,${tag}-early-b"`);

    expect(drawn(page)).toBe(`${tag}-early-a`);
  });

  it("names the ignored datasets in one warning, as long as there are any", async () => {
    const page = await mount(component, tag, `${attrs} datasets="x,y,$z"`);
    expect(ignored(page)).toEqual([expect.stringContaining('"y, $z"')]);

    await setDatasets(page, "x,w");
    expect(ignored(page)).toEqual([expect.stringContaining('"w"')]);

    await setDatasets(page, "x");
    expect(ignored(page)).toEqual([]);
  });
});

describe("a component that draws one dataset", () => {
  it.each([
    ["bn-table", Table],
    ["bn-chart-structure", ChartStructure],
  ])("%s takes the meta of the first name only", async (tag, component) => {
    const page = await mount(component, tag, `datasets="${tag}-meta_a,${tag}-meta_b"`);

    publish(`${tag}-meta_a`, "ac1");
    publish(`${tag}-meta_b`, "pl1");
    await page.waitForChanges();

    expect(page.rootInstance.prepareScenarios()).toEqual(["ac1"]);
  });

  it("does not take the meta of an ignored dataset for a datasource", async () => {
    publish("ignored_meta", "pl1");
    const page = await mount(Table, "bn-table", `datasets="$plain,ignored_meta"`);

    publish("ignored_meta", "pp1");
    await page.waitForChanges();

    expect(page.rootInstance.datasetMeta).toBeNull();
  });

  it.each([
    ["$first_src,first_ds", "first_src"],
    ["first_ds,$first_src", "first_ds"],
    [",first_ds", "first_ds"],
    [",$first_src,first_ds", "first_src"],
    [" ,first_ds", "first_ds"],
  ])("reads %s as %s", async (datasets, expected) => {
    publish("first_src");
    publish("first_ds");

    const page = await mount(Table, "bn-table", `datasets="${datasets}"`);
    expect(drawn(page)).toBe(expected);

    publish("first_src");
    publish("first_ds");
    await page.waitForChanges();
    expect(drawn(page)).toBe(expected);

    publish("first_ds");
    publish("first_src");
    await page.waitForChanges();
    expect(drawn(page)).toBe(expected);
  });

  it.each(["a", "a,a", "a,,a", "a, "])("gives no warning for %j", async (datasets) => {
    const page = await mount(Table, "bn-table", `datasets="${datasets}"`);
    expect(ignored(page)).toEqual([]);
  });

  it("names each ignored dataset once", async () => {
    const page = await mount(Table, "bn-table", `datasets="a,b,b"`);
    expect(ignored(page)).toEqual([expect.stringContaining('Ignored: "b".')]);
  });

  it("follows a change of the first name", async () => {
    publish("swap_a");
    publish("swap_b");
    const page = await mount(Table, "bn-table", `datasets="swap_a,swap_b"`);

    await setDatasets(page, "swap_b,swap_a");
    expect(drawn(page)).toBe("swap_b");

    publish("swap_a");
    await page.waitForChanges();
    expect(drawn(page)).toBe("swap_b");
  });
});

describe("bn-text", () => {
  it("still reads every name in datasets", async () => {
    const page = await mount(
      Text,
      "bn-text",
      `datasets="text_a,text_b" value="\${data.text_a[0].ac1} \${data.text_b[0].pl1}"`,
    );

    publish("text_a", "ac1");
    publish("text_b", "pl1");
    await page.waitForChanges();

    expect(page.root.shadowRoot.querySelector("span.container").textContent).toBe("1 1");
    expect(ignored(page)).toEqual([]);
  });
});
