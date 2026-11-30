/**
 * Page, layout and readiness checks against the built package in a real Chrome.
 *
 * Spec tests run under mock-doc, which has no layout, no print and no CSS
 * cascade. Page sizes, the number of printed pages and the behaviour of a
 * component that throws can only be seen in a browser.
 *
 * Usage: npm run build && npm run test:dist
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { esc, load, open, until } from "./harness.mjs";

const PX_PER_INCH = 96;

/** [format, width, height] in CSS px, in the native orientation of the format. */
const FORMATS = [
  ["xga", 1024, 768],
  ["hd", 1280, 720],
  ["full-hd", 1920, 1080],
  ["4k", 3840, 2160],
  ["4k2k", 4096, 2160],
  ["a6", 4.13 * PX_PER_INCH, 5.83 * PX_PER_INCH],
  ["a5", 5.83 * PX_PER_INCH, 8.27 * PX_PER_INCH],
  ["a4", 8.27 * PX_PER_INCH, 11.69 * PX_PER_INCH],
  ["a3", 11.69 * PX_PER_INCH, 16.54 * PX_PER_INCH],
  ["a2", 16.54 * PX_PER_INCH, 23.39 * PX_PER_INCH],
  ["a1", 23.39 * PX_PER_INCH, 33.11 * PX_PER_INCH],
  ["a0", 33.11 * PX_PER_INCH, 46.81 * PX_PER_INCH],
  ["letter", 8.5 * PX_PER_INCH, 11 * PX_PER_INCH],
  ["legal", 8.5 * PX_PER_INCH, 14 * PX_PER_INCH],
  ["tabloid", 11 * PX_PER_INCH, 17 * PX_PER_INCH],
  ["ledger", 17 * PX_PER_INCH, 11 * PX_PER_INCH],
];

const rows = [
  {
    setname: "de",
    operation: "+",
    date: "2024-01-01",
    rowGroup: "Group",
    rowGroupIndex: 1,
    category: "Shirts",
    categoryIndex: 1,
    subCategory: "",
    subCategoryIndex: 1,
    ac1: 10,
    ac2: 20,
    ac3: 30,
    pl1: 12,
  },
];
const sales =
  `<bn-datasource name="sales_src">${esc(JSON.stringify(rows))}</bn-datasource>` +
  `<bn-dataset name="sales" datasources="sales_src">SELECT * FROM sales_src</bn-dataset>`;

// Chrome lays out in steps of 1/64 px
const close = (actual, expected) => Math.abs(actual - expected) < 0.02;

test("page formats: every format has its true size, in both orientations", async () => {
  const cases = FORMATS.flatMap(([format, width, height]) => {
    const native = width >= height ? "landscape" : "portrait";
    const other = native === "landscape" ? "portrait" : "landscape";
    return [
      { format, attrs: `format="${format}"`, width, height },
      { format, attrs: `format="${format}" orientation="${native}"`, width, height },
      { format, attrs: `format="${format}" orientation="${other}"`, width: height, height: width },
    ];
  });
  const { page } = await open(cases.map((c) => `<bn-page ${c.attrs}></bn-page>`).join(""));

  const sizes = await page.$$eval("bn-page", (els) =>
    els.map((el) => {
      const style = getComputedStyle(el);
      return { width: parseFloat(style.width), height: parseFloat(style.height) };
    }),
  );
  assert.equal(sizes.length, cases.length);
  cases.forEach((c, index) => {
    assert.ok(
      close(sizes[index].width, c.width) && close(sizes[index].height, c.height),
      `${c.attrs}: ${JSON.stringify(sizes[index])}, expected ${c.width} x ${c.height}`,
    );
  });
});

test("page formats: an unknown format keeps the default size and warns", async () => {
  const { page } = await open(`<bn-page format="full_hd"></bn-page>`);

  const result = await page.$eval("bn-page", (el) => ({
    width: getComputedStyle(el).width,
    height: getComputedStyle(el).height,
    ids: JSON.parse(el.getAttribute("has-error") ?? "[]").map((item) => item.id),
  }));
  assert.deepEqual(result, { width: "1024px", height: "768px", ids: ["WARN_format"] });
});

// A page fills the sheet exactly, so the document must not add a margin of its own.
const removeBodyMargin = (page) => page.addStyleTag({ content: "body { margin: 0; }" });

/** Page count and page boxes of a PDF that Chrome wrote. */
const pdfInfo = (pdf) => {
  const text = Buffer.from(pdf).toString("latin1");
  return {
    pages: (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length,
    boxes: [...new Set(text.match(/\/MediaBox\s*\[[^\]]+\]/g) ?? [])],
  };
};

for (const [format, orientation, width, height] of [
  ["a4", "portrait", 8.27, 11.69],
  ["a4", "landscape", 11.69, 8.27],
  ["a3", "portrait", 11.69, 16.54],
  ["letter", "portrait", 8.5, 11],
  ["xga", "landscape", 1024 / PX_PER_INCH, 768 / PX_PER_INCH],
  ["full-hd", "landscape", 1920 / PX_PER_INCH, 1080 / PX_PER_INCH],
]) {
  test(`print: three ${format} ${orientation} pages are three sheets`, async () => {
    const layoutPage =
      `<bn-layout-page page-format="${format}" page-orientation="${orientation}">` +
      `<bn-text slot="slot-0" value="page"></bn-text></bn-layout-page>`;
    const { page } = await open(layoutPage.repeat(3));
    await removeBodyMargin(page);

    const rule = await page.$eval("style[data-bn-page-size]", (style) => style.textContent);
    assert.match(rule, /^@page \{ size: \S+ \S+; \}$/);

    // a caller that passes the paper size, and one that lets the page decide
    const margin = { top: 0, right: 0, bottom: 0, left: 0 };
    const fixed = pdfInfo(await page.pdf({ width: `${width}in`, height: `${height}in`, margin }));
    const fromCss = pdfInfo(await page.pdf({ preferCSSPageSize: true }));

    assert.equal(fixed.pages, 3, `paper size passed in: ${JSON.stringify(fixed)}`);
    assert.equal(fromCss.pages, 3, `preferCSSPageSize: ${JSON.stringify(fromCss)}`);
    assert.equal(fromCss.boxes.length, 1, JSON.stringify(fromCss.boxes));
    // the sheet has the size of the page (PDF points, 72 per inch), not the letter default
    const [, , boxWidth, boxHeight] = fromCss.boxes[0].match(/[\d.]+/g).map(Number);
    assert.ok(Math.abs(boxWidth - width * 72) < 1 && Math.abs(boxHeight - height * 72) < 1, fromCss.boxes[0]);
  });
}

test("print: a format that is set as a property after the load reaches the @page rule", async () => {
  const { page } = await open(`<bn-layout-page></bn-layout-page>`);
  const rule = () => page.$eval("style[data-bn-page-size]", (style) => style.textContent);
  assert.equal(await rule(), "@page { size: 1024px 768px; }");

  // no attribute is written by the caller: the page reflects the property, and the context watches the attribute
  await page.evaluate(() => {
    const layoutPage = document.querySelector("bn-layout-page");
    layoutPage.pageFormat = "a4";
    layoutPage.pageOrientation = "landscape";
  });
  await until(
    page,
    () => document.head.querySelector("style[data-bn-page-size]").textContent === "@page { size: 11.69in 8.27in; }",
  );
});

/** The page label a layout page prints in its footer. */
const footerLabels = (page) =>
  page.$$eval("bn-layout-page", (els) =>
    els.map((el) => el.shadowRoot.querySelector("bn-footer").shadowRoot.querySelector(".page")?.textContent ?? null),
  );

test("page numbers: a number of the author stays, the other pages are numbered by position", async () => {
  const { page } = await open(
    `<bn-layout-page></bn-layout-page>` +
      `<bn-layout-page page-number="A-1"></bn-layout-page>` +
      `<bn-layout-page page-number="7"></bn-layout-page>` +
      `<bn-layout-page></bn-layout-page>`,
  );

  assert.deepEqual(await footerLabels(page), ["1", "A-1", "7", "4"]);
  // the old code overwrote them 250 ms after the load
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(await footerLabels(page), ["1", "A-1", "7", "4"]);
});

test("page numbers: a page that is added later gets its number", async () => {
  const { page } = await open(`<bn-layout-page></bn-layout-page>`);

  await page.evaluate(() => {
    document.querySelector("bn-context").append(document.createElement("bn-layout-page"));
  });
  await until(page, () => document.querySelectorAll("bn-layout-page.hydrated").length === 2);
  await until(
    page,
    () =>
      document
        .querySelectorAll("bn-layout-page")[1]
        .shadowRoot.querySelector("bn-footer")
        .shadowRoot?.querySelector(".page")?.textContent === "2",
  );
});

test("orientation: a portrait page in a landscape document is turned onto the sheet", async () => {
  const { page } = await open(
    `<bn-layout-page id="turned" page-format="a4" page-orientation="portrait"></bn-layout-page>` +
      `<bn-layout-page id="plain" page-format="a4" page-orientation="landscape"></bn-layout-page>`,
    {},
    `render-orientation="landscape"`,
  );
  await removeBodyMargin(page);

  const boxes = await page.$$eval("bn-layout-page", (els) =>
    els.map((el) => {
      const host = el.getBoundingClientRect();
      const inner = el.shadowRoot.querySelector("bn-page");
      const box = inner.getBoundingClientRect();
      return {
        id: el.id,
        host: [host.width, host.height],
        // where the rotated page ends up on screen
        page: [box.left - host.left, box.top - host.top, box.width, box.height],
        transform: inner.style.transform,
      };
    }),
  );
  const [sheetWidth, sheetHeight] = [11.69 * PX_PER_INCH, 8.27 * PX_PER_INCH];
  const [turned, plain] = boxes;
  // the turned host takes the size of the sheet. The plain one is a block as wide as the window.
  assert.ok(close(turned.host[0], sheetWidth) && close(turned.host[1], sheetHeight), JSON.stringify(turned));
  assert.notEqual(turned.transform, "");
  assert.equal(plain.transform, "");
  for (const box of boxes) {
    // on screen both pages cover a landscape sheet, from the top left corner of their host
    assert.ok(
      close(box.page[0], 0) &&
        close(box.page[1], 0) &&
        close(box.page[2], sheetWidth) &&
        close(box.page[3], sheetHeight),
      JSON.stringify(box),
    );
  }

  const pdf = pdfInfo(await page.pdf({ preferCSSPageSize: true }));
  assert.equal(pdf.pages, 2, JSON.stringify(pdf));
});

test("layout: 1-over-3 has three columns and uses the full width", async () => {
  const cells = (prefix) =>
    [0, 1, 2, 3].map((index) => `<bn-text slot="${prefix}${index}" value="${index}"></bn-text>`).join("");
  const { page } = await open(
    `<bn-layout-page page-layout="1-over-3">${cells("slot-")}</bn-layout-page>` +
      `<bn-layout-card card-layout="1-over-3">${cells("card-slot-")}</bn-layout-card>`,
  );

  const grids = await page.$$eval("bn-layout-page, bn-layout-card", (els) =>
    els.map((el) => {
      const grid = [...el.shadowRoot.querySelectorAll("div")].find((div) => getComputedStyle(div).display === "grid");
      return {
        tag: el.localName,
        columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
        width: grid.getBoundingClientRect().width,
        firstCell: grid.firstElementChild.getBoundingClientRect().width,
      };
    }),
  );
  assert.equal(grids.length, 2);
  for (const grid of grids) {
    // a blank in the template used to add a fourth, empty column: the content took three quarters of the width
    assert.equal(grid.columns, 3, JSON.stringify(grid));
    assert.ok(close(grid.firstCell, grid.width), JSON.stringify(grid));
  }
});

test("layout: a custom template that is no template is one cell and a warning, not a failed page", async () => {
  const { page } = await open(
    `<bn-layout-page page-layout="custom-template" page-custom-template="a b"><bn-text slot="slot-0" value="x"></bn-text></bn-layout-page>`,
  );

  const result = await page.$eval("bn-layout-page", (el) => ({
    slots: el.shadowRoot.querySelectorAll("slot:not([name=annotations])").length,
    items: JSON.parse(el.getAttribute("has-error") ?? "[]").map((item) => [item.id, item.type]),
  }));
  assert.deepEqual(result, { slots: 1, items: [["WARN_pageCustomTemplate", "warning"]] });
});

test("orientation: the sheet of a portrait document with default pages is portrait", async () => {
  // no page-format: the page is XGA landscape and is turned, so the sheet must be 768 x 1024
  const { page } = await open(
    `<bn-layout-page></bn-layout-page><bn-layout-page></bn-layout-page>`,
    {},
    `render-orientation="portrait"`,
  );
  await removeBodyMargin(page);

  assert.equal(
    await page.$eval("style[data-bn-page-size]", (style) => style.textContent),
    "@page { size: 768px 1024px; }",
  );
  const pdf = pdfInfo(await page.pdf({ preferCSSPageSize: true }));
  assert.equal(pdf.pages, 2, JSON.stringify(pdf));
  const [, , boxWidth, boxHeight] = pdf.boxes[0].match(/[\d.]+/g).map(Number);
  assert.ok(Math.abs(boxWidth - 576) < 1 && Math.abs(boxHeight - 768) < 1, pdf.boxes[0]);
});

const DATA_HOSTS = [
  ["bn-table", `scenarios="ac1"`],
  ["bn-chart-time", `scenarios="ac1"`],
  ["bn-chart-structure", `scenarios="ac1"`],
  ["bn-chart-bullet", `actual="ac1" target="pl1"`],
  ["bn-chart-scatter", `x="ac1" y="ac2"`],
  ["bn-chart-bubble", `x="ac1" y="ac2" size="ac3"`],
];

test("failures: a filter AlaSQL cannot read is an ERR_sql item on the table and the charts", async () => {
  const { page } = await open(
    sales +
      DATA_HOSTS.map(([tag, attrs]) => `<${tag} datasets="sales" ${attrs} filter="category ="></${tag}>`).join(""),
  );

  const hosts = await page.$$eval(DATA_HOSTS.map(([tag]) => tag).join(","), (els) =>
    els.map((el) => ({
      tag: el.localName,
      items: JSON.parse(el.getAttribute("has-error") ?? "[]"),
      // "No Data" would hide that the query is wrong
      noData: [...el.shadowRoot.querySelectorAll("*")].some((inner) => inner.shadowRoot?.querySelector(".empty-state")),
    })),
  );
  assert.equal(hosts.length, DATA_HOSTS.length);
  for (const host of hosts) {
    assert.ok(
      host.items.some((item) => item.id === "ERR_sql" && item.type === "error"),
      JSON.stringify(host),
    );
    assert.equal(host.noData, false, host.tag);
  }
  // an ERR_sql item is not a failed component: the page counts as rendered
  assert.deepEqual(await page.evaluate(() => window.componentRegisterFailures), []);
});

test("failures: a working filter reports nothing", async () => {
  const { page } = await open(
    sales +
      DATA_HOSTS.map(([tag, attrs]) => `<${tag} datasets="sales" ${attrs} filter="category = 'Shirts'"></${tag}>`).join(
        "",
      ),
  );

  const ids = await page.$$eval(DATA_HOSTS.map(([tag]) => tag).join(","), (els) =>
    els.flatMap((el) => JSON.parse(el.getAttribute("has-error") ?? "[]").filter((item) => item.type === "error")),
  );
  assert.deepEqual(ids, []);
});

// "No rows" is a normal state. A visual that throws on it would now fail the whole page.
for (const [name, attrs] of [
  ["a filter that matches no row", `datasets="sales" filter="1 = 0"`],
  ["a dataset that does not exist", `datasets="missing"`],
  ["no dataset", ``],
]) {
  test(`readiness: the table and the charts render with ${name}`, async () => {
    const lines = [];
    const { page } = await load(sales + DATA_HOSTS.map(([tag, own]) => `<${tag} ${own} ${attrs}></${tag}>`).join(""));
    page.on("console", (message) => message.type() === "error" && lines.push(message.text()));

    await until(page, () => window.componentRegisterIsRenderedResult !== undefined);
    await until(
      page,
      () => window.componentRegisterIsRenderedResult === true || window.componentRegisterFailures.length > 0,
    );

    assert.deepEqual(await page.evaluate(() => window.componentRegisterFailures), []);
    assert.deepEqual(lines, []);
  });
}

test("readiness: a page that rendered has the flag true and no failures", async () => {
  const { page } = await open(
    sales + `<bn-layout-page><bn-table slot="slot-0" datasets="sales" scenarios="ac1"></bn-table></bn-layout-page>`,
  );

  assert.deepEqual(
    await page.evaluate(() => ({
      rendered: window.componentRegisterIsRenderedResult,
      failures: window.componentRegisterFailures,
    })),
    { rendered: true, failures: [] },
  );
});

test("readiness: an element outside of bn-context is a failure", async () => {
  // The script runs while the document is parsed: the datasource sits next to the context, not in it.
  const { page } = await load(
    `<bn-text value="fine"></bn-text>` +
      `<script>document.body.append(Object.assign(document.createElement("bn-datasource"), { id: "stray", textContent: "[]" }));</script>`,
  );

  await until(page, () => window.componentRegisterIsRenderedResult !== undefined);
  await new Promise((resolve) => setTimeout(resolve, 800));

  const result = await page.evaluate(() => ({
    rendered: window.componentRegisterIsRenderedResult,
    failures: window.componentRegisterFailures,
  }));
  assert.equal(result.rendered, false);
  assert.equal(result.failures.length, 1, JSON.stringify(result.failures));
  assert.equal(result.failures[0].tag, "bn-datasource");
  assert.equal(result.failures[0].id, "stray");
  assert.match(result.failures[0].message, /bn-context/);
});

test("readiness: a component that throws in render is a failure, and the flag is false", async () => {
  const lines = [];
  // The script runs while the document is parsed, before the engine module: the first render of the page throws.
  const { page } = await load(
    `<bn-layout-page id="broken"></bn-layout-page><bn-text value="fine"></bn-text>` +
      `<script>document.getElementById("broken").closest = () => { throw new Error("boom"); };</script>`,
  );
  page.on("console", (message) => lines.push(message.text()));

  await until(page, () => window.componentRegisterIsRenderedResult !== undefined);
  // the result is final: wait for one more quiet period and read it again
  await new Promise((resolve) => setTimeout(resolve, 800));

  const result = await page.evaluate(() => ({
    rendered: window.componentRegisterIsRenderedResult,
    failures: window.componentRegisterFailures,
  }));
  assert.equal(result.rendered, false);
  assert.deepEqual(result.failures, [{ tag: "bn-layout-page", id: "broken", message: "boom" }]);
  // same console line as before, with the value false
  assert.ok(lines.includes("componentRegisterIsRendered: false"), lines.join("\n"));
  assert.ok(!lines.includes("componentRegisterIsRendered: true"), lines.join("\n"));
});

const RULESET_ROWS = JSON.stringify(
  [1, 2, 3].map((month) => ({
    date: `2024-0${month}-01`,
    rowGroup: "G",
    rowGroupIndex: 1,
    category: "A",
    categoryIndex: 1,
    operation: "+",
    ac1: 10 + month,
    pp1: 8 + month,
  })),
);

/** What table, time chart and structure chart show for the scenario pp, with an optional rule set. */
async function scenarioLook(ruleset) {
  const { page } = await open(
    ruleset +
      `<bn-datasource name="d">${esc(RULESET_ROWS)}</bn-datasource>` +
      `<bn-table datasets="$d" scenarios="ac1,pp1" bar-columns="pp1" scale="none"></bn-table>` +
      `<bn-chart-time datasets="$d" scenarios="ac1,pp1" date-interval="month" scale="none" unit-scaling="1" show-overlay-avg="false"></bn-chart-time>` +
      `<bn-chart-structure datasets="$d" scenarios="ac1,pp1" scale="none" unit-scaling="1"></bn-chart-structure>`,
  );
  const look = await page.evaluate(() => {
    const inner = (tag) => document.querySelector(tag).shadowRoot.querySelector(`${tag}-renderer`).shadowRoot;
    const fills = (root, selector) => [
      ...new Set([...root.querySelectorAll(selector)].map((r) => r.getAttribute("fill"))),
    ];
    const texts = (root) => [...root.querySelectorAll("svg text")].map((t) => t.textContent);
    const [labels, underlines] = [...inner("bn-table").querySelectorAll("thead tr")];
    return {
      tableLabels: [...labels.children].map((th) => th.textContent.trim()),
      tableUnderlines: [...underlines.children].map((th) => th.className.trim().split(" ")[0]),
      tableBars: fills(inner("bn-table"), "tbody svg rect"),
      timeBars: fills(inner("bn-chart-time"), "svg rect"),
      timeLabels: texts(inner("bn-chart-time")),
      structureBars: fills(inner("bn-chart-structure"), "svg rect"),
      structureLabels: texts(inner("bn-chart-structure")),
    };
  });
  await page.close();
  return look;
}

test("rule set: without one a scenario keeps its own look and its translated name", async () => {
  const look = await scenarioLook("");

  assert.deepEqual(look.tableLabels, ["", "PY", "AC"]);
  assert.deepEqual(look.tableUnderlines, ["category", "pp1", "ac1"]);
  assert.ok(look.tableBars.includes("#A6A6A6"));
  assert.ok(look.timeBars.includes("#a6a6a6") && look.timeLabels.includes("PY"));
  assert.ok(look.structureBars.includes("#a6a6a6") && look.structureLabels.includes("PY"));
  for (const bars of [look.tableBars, look.timeBars, look.structureBars]) {
    assert.ok(!bars.some((fill) => fill.startsWith("url(")), `no hatch expected: ${bars}`);
  }
});

test("rule set: name and colorIndex change the scenario in table, time chart and structure chart", async () => {
  const look = await scenarioLook(`<bn-ruleset>{"scenarios":{"pp":{"name":"Prior","colorIndex":30}}}</bn-ruleset>`);

  assert.deepEqual(look.tableLabels, ["", "Prior", "AC"]);
  // the line under the column is the one of the forecast look
  assert.deepEqual(look.tableUnderlines, ["category", "fc1", "ac1"]);
  for (const [name, bars] of Object.entries({
    table: look.tableBars,
    time: look.timeBars,
    structure: look.structureBars,
  })) {
    assert.ok(
      bars.some((fill) => fill.startsWith("url(#pattern")),
      `${name}: hatched bars expected, got ${bars}`,
    );
    assert.ok(!bars.some((fill) => fill.toLowerCase() === "#a6a6a6"), `${name}: no bar in the pp look expected`);
  }
  assert.ok(look.timeLabels.includes("Prior") && !look.timeLabels.includes("PY"));
  assert.ok(look.structureLabels.includes("Prior") && !look.structureLabels.includes("PY"));
  // the other scenario is untouched
  assert.ok(look.timeBars.includes("#404040") && look.timeLabels.includes("AC"));
});

test("image: fills its slot, keeps the aspect ratio and sits at the top left", async () => {
  const svg = (attrs, w, h) =>
    "data:image/svg+xml;base64," +
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><rect width="${w}" height="${h}" fill="red"/></svg>`,
    ).toString("base64");
  const sources = [
    // only a viewBox: no intrinsic width, used to be drawn with width 0
    svg('viewBox="0 0 29.2 39"', 29.2, 39),
    // larger than the slot: used to run past it
    svg('width="1000" height="600" viewBox="0 0 5 3"', 5, 3),
    // smaller than the slot
    svg('width="20" height="10"', 20, 10),
  ];
  const images = (prefix) =>
    sources.map((source, index) => `<bn-image slot="${prefix}${index}" source="${source}"></bn-image>`).join("");
  const { page } = await open(
    `<bn-layout-page page-layout="2x2">${images("slot-")}` +
      `<bn-layout-card slot="slot-3" card-layout="2x2">${images("card-slot-")}</bn-layout-card></bn-layout-page>`,
  );
  await until(page, () =>
    [...document.querySelectorAll("bn-image")].every((el) => el.shadowRoot.querySelector("img")?.complete),
  );

  const boxes = await page.$$eval("bn-image", (els) =>
    els.map((el) => {
      const img = el.shadowRoot.querySelector("img");
      const style = getComputedStyle(img);
      const cell = el.assignedSlot.parentElement.getBoundingClientRect();
      const box = img.getBoundingClientRect();
      return {
        cell: { left: cell.left, top: cell.top, width: cell.width, height: cell.height },
        box: { left: box.left, top: box.top, width: box.width, height: box.height },
        objectFit: style.objectFit,
        objectPosition: style.objectPosition,
      };
    }),
  );
  assert.equal(boxes.length, 6);
  for (const { cell, box, objectFit, objectPosition } of boxes) {
    const info = JSON.stringify({ cell, box });
    assert.ok(cell.width > 50 && cell.height > 50, info);
    // the element box is the cell; object-fit draws the picture inside it uncut, with its own ratio
    assert.ok(close(box.left, cell.left) && close(box.top, cell.top), info);
    assert.ok(close(box.width, cell.width) && close(box.height, cell.height), info);
    assert.equal(objectFit, "contain");
    assert.equal(objectPosition, "0% 0%");
  }
});
