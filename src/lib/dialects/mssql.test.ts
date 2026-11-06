import { describe, expect, it } from "vitest";
import { dialectFor } from ".";
import { designFromDetails, emptyDesign, newColumn } from "./common";
import { mssqlType, parseMssqlDefault } from "./mssql";
import { parseMssql } from "../explain";
import { splitStatements } from "../sql";
import type { TableDetails } from "../types";

const d = dialectFor("mssql");
const texts = (sql: string) => splitStatements(sql, "mssql").map((s) => s.text);

function orders(): TableDetails {
  return {
    ref: { database: "shop", schema: "dbo", name: "orders" },
    type: "table",
    columns: [
      { name: "id", type: "int", nullable: false, default: null, autoIncrement: true, identity: "by default", comment: "", primaryKey: true },
      { name: "total", type: "decimal(10,2)", nullable: true, default: "((0))", autoIncrement: false, comment: "", primaryKey: false },
      { name: "note", type: "nvarchar(100)", nullable: true, default: null, autoIncrement: false, comment: "Old", primaryKey: false },
    ],
    indexes: [{ name: "PK_orders", columns: ["id"], kind: "unique", primary: true, constraint: true }],
    foreignKeys: [],
    options: { comment: "" },
    primaryKeyName: "PK_orders",
  };
}

describe("SQL Server scripts", () => {
  it("splits on semicolons and GO", () => {
    expect(texts("SELECT 1; SELECT 2\nGO\nSELECT 3\ngo 2\nSELECT [a;b] FROM t")).toEqual(["SELECT 1", "SELECT 2", "SELECT 3", "SELECT [a;b] FROM t"]);
  });

  it("keeps a procedure body together until GO", () => {
    const sql = "CREATE OR ALTER PROCEDURE p AS\nBEGIN\n  SELECT 1;\n  SELECT 2;\nEND\nGO\nEXEC p";
    expect(texts(sql)).toEqual(["CREATE OR ALTER PROCEDURE p AS\nBEGIN\n  SELECT 1;\n  SELECT 2;\nEND", "EXEC p"]);
  });

  it("keeps BEGIN … END blocks whole but splits after them", () => {
    expect(texts("IF 1 = 1 BEGIN SELECT 1; SELECT 2; END; SELECT 3")).toEqual(["IF 1 = 1 BEGIN SELECT 1; SELECT 2; END", "SELECT 3"]);
    expect(texts("BEGIN TRANSACTION; DELETE FROM t; ROLLBACK")).toHaveLength(3);
  });

  it("runs a batch with local variables as one, so they survive", () => {
    expect(texts("DECLARE @n int = 5;\nSELECT @n;\nGO\nSELECT @@VERSION; SELECT 2")).toEqual([
      "DECLARE @n int = 5;\nSELECT @n;",
      "SELECT @@VERSION",
      "SELECT 2",
    ]);
  });
});

describe("SQL Server dialect", () => {
  it("quotes names with brackets and text as N''", () => {
    expect(d.quote("a]b")).toBe("[a]]b]");
    expect(d.literal("it's")).toBe("N'it''s'");
    expect(d.valueSql({ hex: "cafe", len: 2, truncated: false }, "varbinary(10)")).toBe("0xcafe");
  });

  it("unwraps the brackets around stored defaults", () => {
    expect(parseMssqlDefault("((0))")).toEqual({ kind: "value", value: "0" });
    expect(parseMssqlDefault("(N'it''s')")).toEqual({ kind: "value", value: "it's" });
    expect(parseMssqlDefault("(getdate())")).toEqual({ kind: "expression", sql: "getdate()" });
    expect(parseMssqlDefault("((1)+(2))")).toEqual({ kind: "expression", sql: "(1)+(2)" });
  });

  it("writes types from the catalog as in DDL", () => {
    expect(mssqlType("nvarchar", 200, 0, 0)).toBe("nvarchar(100)");
    expect(mssqlType("varbinary", -1, 0, 0)).toBe("varbinary(max)");
    expect(mssqlType("decimal", 9, 10, 2)).toBe("decimal(10,2)");
    expect(mssqlType("datetime2", 8, 27, 7)).toBe("datetime2");
    expect(mssqlType("datetime2", 6, 19, 0)).toBe("datetime2(0)");
  });

  it("pages with OFFSET … FETCH", () => {
    const ref = { database: "shop", schema: "dbo", name: "orders" };
    expect(d.selectPage(ref, { where: "", orderBy: [], limit: 100, offset: 200, rowId: null })).toBe(
      "SELECT * FROM [dbo].[orders] ORDER BY (SELECT NULL) OFFSET 200 ROWS FETCH NEXT 100 ROWS ONLY",
    );
    expect(d.deleteRow(ref, { values: [{ column: "a", value: "1", type: "int" }], limitOne: true })).toBe(
      "DELETE TOP (1) FROM [dbo].[orders] WHERE [a] = 1",
    );
  });

  it("creates a table with an IDENTITY key and descriptions", () => {
    const design = emptyDesign(d);
    design.name = "events";
    design.comment = "Things that happened";
    design.columns.push(newColumn(d, { name: "title", nullable: false, comment: "Short title" }));
    const plan = d.createTable({ database: "shop", schema: "dbo", name: "" }, design);
    expect(plan.statements[0]).toBe(
      "CREATE TABLE [dbo].[events] (\n  [id] int IDENTITY(1,1) NOT NULL,\n  [title] nvarchar(255) NOT NULL,\n  CONSTRAINT [PK_events] PRIMARY KEY ([id])\n)",
    );
    expect(plan.statements[1]).toBe(
      "EXEC sp_addextendedproperty N'MS_Description', N'Things that happened', N'SCHEMA', N'dbo', N'TABLE', N'events'",
    );
    expect(plan.statements[2]).toContain("N'COLUMN', N'title'");
  });

  it("alters columns, defaults and descriptions", () => {
    const details = orders();
    const design = designFromDetails(details, d);
    expect(design.columns[1].default).toEqual({ kind: "value", value: "0" });
    design.columns[1].nullable = false;
    design.columns[1].default = { kind: "value", value: "1" };
    design.columns[2].name = "remark";
    design.columns[2].comment = "";
    const plan = d.alterTable(details.ref, design, details);
    expect(plan.statements).toEqual([
      "UPDATE [dbo].[orders] SET [total] = 1 WHERE [total] IS NULL",
      "ALTER TABLE [dbo].[orders] ALTER COLUMN [total] decimal(10,2) NOT NULL",
      expect.stringContaining("DECLARE @df sysname"),
      "ALTER TABLE [dbo].[orders] ADD DEFAULT 1 FOR [total]",
      "EXEC sp_rename N'[dbo].[orders].[note]', N'remark', N'COLUMN'",
      "EXEC sp_dropextendedproperty N'MS_Description', N'SCHEMA', N'dbo', N'TABLE', N'orders', N'COLUMN', N'remark'",
    ]);
  });

  it("warns that IDENTITY can't be switched on an existing column", () => {
    const details = orders();
    const design = designFromDetails(details, d);
    design.columns[0].autoIncrement = false;
    const plan = d.alterTable(details.ref, design, details);
    expect(plan.warnings.join(" ")).toMatch(/IDENTITY/);
    expect(plan.statements).toEqual([]);
  });
});

describe("SQL Server plans", () => {
  const plan = (runtime: boolean) => `<?xml version="1.0" encoding="utf-16"?>
<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.6">
  <BatchSequence><Batch><Statements>
    <StmtSimple StatementText="SELECT * FROM t WHERE a &gt; 1" StatementType="SELECT" StatementSubTreeCost="0.5">
      <QueryPlan>
        ${runtime ? '<QueryTimeStats CpuTime="2" ElapsedTime="3" />' : ""}
        <RelOp NodeId="0" PhysicalOp="Hash Match" LogicalOp="Inner Join" EstimateRows="10" EstimatedTotalSubtreeCost="0.5">
          ${runtime ? '<RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="12" ActualExecutions="1" ActualElapsedms="3" /></RunTimeInformation>' : ""}
          <Hash>
            <RelOp NodeId="1" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="100" EstimatedTotalSubtreeCost="0.2">
              <IndexScan>
                <Object Database="[shop]" Schema="[dbo]" Table="[t]" Index="[PK_t]" />
                <Predicate><ScalarOperator ScalarString="[shop].[dbo].[t].[a]&gt;(1)" /></Predicate>
              </IndexScan>
            </RelOp>
            <RelOp NodeId="2" PhysicalOp="Index Seek" LogicalOp="Index Seek" EstimateRows="5" EstimatedTotalSubtreeCost="0.1">
              <IndexScan><Object Schema="[dbo]" Table="[u]" Index="[IX_u]" /></IndexScan>
            </RelOp>
          </Hash>
        </RelOp>
      </QueryPlan>
    </StmtSimple>
  </Statements></Batch></BatchSequence>
</ShowPlanXML>`;

  it("reads an estimated plan", () => {
    const p = parseMssql(plan(false));
    expect(p.analyzed).toBe(false);
    expect(p.root).toMatchObject({ label: "Hash Match (Inner Join)", rows: 10, cost: 0.5, actualRows: null });
    expect(p.root.children).toHaveLength(2);
    expect(p.root.children[0]).toMatchObject({
      label: "Clustered Index Scan",
      fullScan: true,
      details: ["on dbo.t", "using PK_t", "filter: [shop].[dbo].[t].[a]>(1)"],
    });
    expect(p.root.children[1]).toMatchObject({ label: "Index Seek", fullScan: false, details: ["on dbo.u", "using IX_u"] });
  });

  it("reads measured rows and time", () => {
    const p = parseMssql(plan(true));
    expect(p.analyzed).toBe(true);
    expect(p.root).toMatchObject({ actualRows: 12, timeMs: 3, loops: 1 });
    expect(p.totalMs).toBe(3);
  });
});
