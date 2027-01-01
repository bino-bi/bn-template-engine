import { createScopedDb } from "../../../../context/scopedDb";
import { DataQueryResultRow } from "../../../../utils/model/DataQueryResultRow";
import { Order, OrderDirection } from "../../../../utils/model/Order";
import { TableType } from "../model";
import { TableComponentConfig } from "../model/TableComponentConfig";
import { DataQuery } from "./DataQuery";

const ABSOLUTE = "dac1_pp1_pos";
const RELATIVE = "drac1_pp1_pos";
const JAN = "2026-01-01";
const FEB = "2026-02-01";

type Values = { ac1?: number | null; pp1?: number | null };

describe("a variance is base minus delta of its own row", () => {
  const db = createScopedDb().db;
  const categories = ["Nord", "West", "Alt", "Neu", "Ost"];
  const row = (category: string, date: string, values: Values, operation = "+") => ({
    rowGroup: category === "Alt" || category === "Neu" ? "Changed" : "Kept",
    rowGroupIndex: category === "Alt" || category === "Neu" ? 2 : 1,
    operation,
    category,
    categoryIndex: categories.indexOf(category),
    subCategory: "x",
    subCategoryIndex: 1,
    date,
    ...values,
  });
  const gaps = [
    row("Nord", JAN, { ac1: 110, pp1: 100 }),
    row("Nord", FEB, { ac1: 120, pp1: 100 }),
    row("West", JAN, { ac1: 60, pp1: 50 }),
    row("West", FEB, { ac1: null, pp1: 50 }),
    row("Alt", JAN, { ac1: null, pp1: 30 }),
    row("Alt", FEB, { ac1: null, pp1: 30 }),
    row("Neu", JAN, { ac1: 20, pp1: null }),
    row("Neu", FEB, { ac1: 20, pp1: null }),
  ];

  const query = (data: object[], props: Partial<TableComponentConfig> = {}): DataQueryResultRow[] => {
    db.tables["source"] = { data };
    const config = Object.assign(new TableComponentConfig(), {
      scenarios: ["pp1", "ac1", ABSOLUTE, RELATIVE],
      type: TableType.SUM,
      sortOrder: new Order(["categoryIndex"]),
      ...props,
    });
    return new DataQuery(config, new Map()).execute(db, "`source`").flat();
  };
  /** pp1, ac1 and both variances of the rows that have the given category or row type. */
  const cells = (rows: DataQueryResultRow[], key: string, bucket = "") =>
    rows
      .filter((r) => r.category === key || r.type === key)
      .map((r) => ["pp1", "ac1", ABSOLUTE, RELATIVE].map((column) => r[column + bucket]));
  const EMPTY = Number.NaN;

  describe.each([TableType.SUM, TableType.OPT])("in a table of type %s", (type) => {
    it("in the entry rows and the total", () => {
      const rows = query(gaps, { type });
      expect(cells(rows, "Nord")).toEqual([[200, 230, 30, 0.15]]);
      expect(cells(rows, "West")).toEqual([[100, 60, -40, -0.4]]);
      expect(cells(rows, "SUM")).toEqual([[360, 330, -30, -30 / 360]]);
    });

    it("stays empty when one side has no value at all", () => {
      const rows = query(gaps, { type });
      expect(cells(rows, "Alt")).toEqual([[60, EMPTY, EMPTY, EMPTY]]);
      expect(cells(rows, "Neu")).toEqual([[EMPTY, 40, EMPTY, EMPTY]]);
    });

    it.each([
      ["reference", ["ac1", ABSOLUTE, RELATIVE]],
      ["base", ["pp1", ABSOLUTE, RELATIVE]],
      ["reference and the base", [ABSOLUTE, RELATIVE]],
    ])("with a table that does not show the %s", (_name, scenarios) => {
      const rows = query(gaps, { type, scenarios });
      const variances = (key: string) => cells(rows, key).map((values) => values.slice(2));
      expect(variances("Nord")).toEqual([[30, 0.15]]);
      expect(variances("West")).toEqual([[-40, -0.4]]);
      expect(variances("Alt")).toEqual([[EMPTY, EMPTY]]);
      expect(variances("Neu")).toEqual([[EMPTY, EMPTY]]);
      expect(variances("SUM")).toEqual([[-30, -30 / 360]]);
    });

    it("in the group sum, and the running sum sets the running values against each other", () => {
      expect(cells(query(gaps, { type, grouped: true }), "GROUP_SUM")).toEqual([
        [300, 290, -10, -10 / 300],
        [60, 40, -20, -20 / 60],
      ]);
      expect(cells(query(gaps, { type, grouped: true, runningSum: true }), "GROUP_SUM")).toEqual([
        [300, 290, -10, -10 / 300],
        [360, 330, -30, -30 / 360],
      ]);
    });

    it("in the REST row, and stays empty there when no row behind it has a reference", () => {
      expect(cells(query(gaps, { type, limit: 1 }), "REST")).toEqual([[160, 100, -60, -0.375]]);

      const noReference = gaps.filter((r) => r.category === "Nord" || r.category === "Neu");
      expect(cells(query(noReference, { type, limit: 1 }), "REST")).toEqual([[EMPTY, 40, EMPTY, EMPTY]]);
    });

    it("in the interval columns", () => {
      const rows = query(gaps, { type, interval: "month", grouped: true });
      const key = Object.keys(rows[rows.length - 1]).find((column) => column.startsWith(`${ABSOLUTE}##2026-02`)) ?? "";
      const february = key.slice(ABSOLUTE.length);
      expect(cells(rows, "SUM", february)).toEqual([[180, 140, -40, -40 / 180]]);
      expect(cells(rows, "West", february)).toEqual([[50, EMPTY, EMPTY, EMPTY]]);
      expect(cells(rows, "GROUP_SUM", february)).toEqual([
        [150, 120, -30, -0.2],
        [30, 20, -10, -10 / 30],
      ]);
      const rest = query(gaps, { type, interval: "month", limit: 1 });
      expect(cells(rest, "REST", february)).toEqual([[80, 20, -60, -0.75]]);
    });

    it("in the thereof rows, and stays empty there without a reference", () => {
      const thereOf = ["West", "Neu"].map((category) => ({ rowGroup: "", category, subCategory: "", partOf: "" }));
      const drill = query(gaps, { type, thereOf }).filter((r) => r.type === "DRILLELEMENT");
      expect(cells(drill, "West")).toEqual([[100, 60, -40, -0.4]]);
      expect(cells(drill, "Neu")).toEqual([[EMPTY, 40, EMPTY, EMPTY]]);
    });

    it.each([
      ["absent", undefined],
      ["null", null],
    ])("with base and delta in separate source rows, the other value %s", (_name, missing) => {
      const side = (values: Values) => (missing === undefined ? values : { ac1: missing, pp1: missing, ...values });
      const rows = query([row("Nord", JAN, side({ ac1: 110 })), row("Nord", JAN, side({ pp1: 100 }))], { type });
      expect(cells(rows, "Nord")).toEqual([[100, 110, 10, 0.1]]);
      expect(cells(rows, "SUM")).toEqual([[100, 110, 10, 0.1]]);
    });

    it("keeps a real 0 apart from a missing value", () => {
      const rows = query([row("Nord", JAN, { ac1: 0, pp1: 100 }), row("West", JAN, { ac1: null, pp1: 100 })], { type });
      expect(cells(rows, "Nord")).toEqual([[100, 0, -100, -1]]);
      expect(cells(rows, "West")).toEqual([[100, EMPTY, EMPTY, EMPTY]]);
    });

    it.each([OrderDirection.DESC, OrderDirection.ASC])("sorts by the printed variance, %s", (direction) => {
      // the difference of the complete rows alone would put West (+10) before Ost (-10)
      const data = [...gaps, row("Ost", JAN, { ac1: 45, pp1: 50 }), row("Ost", FEB, { ac1: 45, pp1: 50 })];
      const printed = (column: string) =>
        query(data, { type, sortOrder: new Order([column], direction) })
          .filter((r) => r.type === "ENTRY")
          .map((r) => r[column]);
      const sorted = (values: number[]) => (direction === OrderDirection.DESC ? values : [...values].reverse());
      expect(printed(ABSOLUTE)).toEqual([...sorted([30, -10, -40]), EMPTY, EMPTY]);
      expect(printed(RELATIVE)).toEqual([...sorted([0.15, -0.1, -0.4]), EMPTY, EMPTY]);
    });
  });

  describe("with rows of the operation -", () => {
    const data = [
      row("Nord", JAN, { ac1: 100, pp1: 80 }),
      row("Nord", FEB, { ac1: null, pp1: 90 }),
      row("West", JAN, { ac1: 30, pp1: 20 }, "-"),
      row("West", FEB, { ac1: 10, pp1: null }, "-"),
    ];
    const total = [150, 60, -90, -0.6];

    it("has signed entry rows in a sum table", () => {
      const rows = query(data, { type: TableType.SUM, grouped: true });
      expect(cells(rows, "Nord")).toEqual([[170, 100, -70, -70 / 170]]);
      expect(cells(rows, "West")).toEqual([[-20, -40, -20, -1]]);
      expect(cells(rows, "GROUP_SUM")).toEqual([total]);
      expect(cells(rows, "SUM")).toEqual([total]);
    });

    it("has unsigned entry rows and signed sums in an opt table", () => {
      const rows = query(data, { type: TableType.OPT, grouped: true });
      expect(cells(rows, "Nord")).toEqual([[170, 100, -70, -70 / 170]]);
      expect(cells(rows, "West")).toEqual([[20, 40, 20, 1]]);
      expect(cells(rows, "GROUP_SUM")).toEqual([total]);
      expect(cells(rows, "SUM")).toEqual([total]);
    });
  });

  it("gives the same numbers as the sum of the differences when the data has no gaps", () => {
    const data = [
      row("Nord", JAN, { ac1: 110, pp1: 100 }),
      row("Nord", FEB, { ac1: 120, pp1: 100 }),
      row("West", JAN, { ac1: 60, pp1: 50 }),
      row("West", FEB, { ac1: 40, pp1: 50 }),
      row("Alt", JAN, { ac1: 10, pp1: 30 }, "-"),
    ];
    const rows = query(data, { type: TableType.SUM, grouped: true });
    expect(cells(rows, "Nord")).toEqual([[200, 230, 30, 0.15]]);
    expect(cells(rows, "West")).toEqual([[100, 100, 0, 0]]);
    expect(cells(rows, "Alt")).toEqual([[-30, -10, 20, 20 / 30]]);
    expect(cells(rows, "GROUP_SUM")).toEqual([
      [300, 330, 30, 0.1],
      [-30, -10, 20, 20 / 30],
    ]);
    expect(cells(rows, "SUM")).toEqual([[270, 320, 50, 50 / 270]]);
    expect(cells(query(data, { limit: 1 }), "REST")).toEqual([[70, 90, 20, 20 / 70]]);
  });
});
