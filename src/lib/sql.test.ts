import { describe, expect, it } from "vitest";
import { firstKeyword, isDestructive, quoteString, splitStatements, statementAt } from "./sql";

const texts = (sql: string, family: "mysql" | "postgres" | "sqlite") => splitStatements(sql, family).map((s) => s.text);

describe("splitStatements", () => {
  it("splits on semicolons and keeps offsets", () => {
    const sql = "SELECT 1;\n  SELECT 2 ;SELECT 3";
    const spans = splitStatements(sql, "mysql");
    expect(spans.map((s) => s.text)).toEqual(["SELECT 1", "SELECT 2", "SELECT 3"]);
    for (const s of spans) expect(sql.slice(s.start, s.end)).toBe(s.text);
  });

  it("ignores semicolons in strings, identifiers and comments", () => {
    const sql = `SELECT 'a;b', "c;d", \`e;f\` -- g;h
    FROM t /* i;j */ WHERE x = 'it''s;'; SELECT 2`;
    expect(texts(sql, "mysql")).toHaveLength(2);
    expect(texts("SELECT 'a\\';b'; SELECT 2", "mysql")).toEqual(["SELECT 'a\\';b'", "SELECT 2"]);
    // Postgres strings don't use backslash escapes, except E'' strings.
    expect(texts("SELECT 'a\\'; SELECT 2", "postgres")).toEqual(["SELECT 'a\\'", "SELECT 2"]);
    expect(texts("SELECT E'a\\';b'; SELECT 2", "postgres")).toEqual(["SELECT E'a\\';b'", "SELECT 2"]);
  });

  it("drops statements that are only comments", () => {
    expect(texts("-- nothing;\n/* here */;\nSELECT 1;", "postgres")).toEqual(["SELECT 1"]);
    expect(texts("# mysql comment\nSELECT 1", "mysql")).toEqual(["# mysql comment\nSELECT 1"]);
  });

  it("handles Postgres dollar quoting", () => {
    const fn = `CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql`;
    const tagged = `DO $body$ BEGIN PERFORM 1; END $body$`;
    expect(texts(`${fn}; ${tagged}; SELECT $1`, "postgres")).toEqual([fn, tagged, "SELECT $1"]);
  });

  it("follows the MySQL DELIMITER command", () => {
    const sql = `DELIMITER //
CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END //
DELIMITER ;
CALL p();`;
    expect(texts(sql, "mysql")).toEqual(["CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END", "CALL p()"]);
  });

  it("keeps MySQL routine bodies together without DELIMITER", () => {
    const proc = `CREATE DEFINER=\`root\`@\`localhost\` PROCEDURE p(IN x INT)
BEGIN
  IF x > 0 THEN SELECT 1; ELSE SELECT 2; END IF;
  label: LOOP LEAVE label; END LOOP;
  SELECT CASE WHEN x THEN 1 ELSE 0 END;
  BEGIN SELECT 3; END;
END`;
    expect(texts(`${proc};\nSELECT 4;`, "mysql")).toEqual([proc, "SELECT 4"]);
    const fn = "CREATE FUNCTION f() RETURNS INT DETERMINISTIC RETURN 1";
    expect(texts(`${fn}; SELECT f();`, "mysql")).toEqual([fn, "SELECT f()"]);
    expect(texts("CREATE TABLE t (a INT); BEGIN; COMMIT;", "mysql")).toEqual(["CREATE TABLE t (a INT)", "BEGIN", "COMMIT"]);
  });

  it("keeps SQLite trigger bodies together", () => {
    const trig = `CREATE TRIGGER t AFTER INSERT ON x BEGIN
  UPDATE y SET n = CASE WHEN n IS NULL THEN 1 ELSE n + 1 END;
  INSERT INTO log VALUES (1);
END`;
    expect(texts(`${trig};\nSELECT 1;`, "sqlite")).toEqual([trig, "SELECT 1"]);
    expect(texts("BEGIN; INSERT INTO t VALUES (1); COMMIT;", "sqlite")).toEqual(["BEGIN", "INSERT INTO t VALUES (1)", "COMMIT"]);
  });

  it("reads SQLite bracket identifiers", () => {
    expect(texts("SELECT [a;b] FROM t; SELECT 2", "sqlite")).toEqual(["SELECT [a;b] FROM t", "SELECT 2"]);
  });
});

describe("statementAt", () => {
  const sql = "SELECT 1;\n\nSELECT 2;\nSELECT 3";
  const spans = splitStatements(sql, "postgres");
  it("finds the statement under the cursor", () => {
    expect(statementAt(spans, 3)?.text).toBe("SELECT 1");
    expect(statementAt(spans, sql.indexOf("2"))?.text).toBe("SELECT 2");
    expect(statementAt(spans, sql.length)?.text).toBe("SELECT 3");
  });
  it("counts the delimiter as part of the statement", () => {
    expect(statementAt(spans, sql.indexOf(";") + 1)?.text).toBe("SELECT 1");
  });
  it("uses the previous statement in the gap between two", () => {
    expect(statementAt(spans, sql.indexOf("\n\n") + 1)?.text).toBe("SELECT 1");
  });
});

describe("helpers", () => {
  it("quotes strings for each dialect", () => {
    expect(quoteString("it's \\ new\nline", "mysql")).toBe("'it\\'s \\\\ new\\nline'");
    expect(quoteString("it's \\", "postgres")).toBe("'it''s \\'");
  });
  it("reads the first keyword", () => {
    expect(firstKeyword("  -- hi\n (SELECT 1)")).toBe("SELECT");
    expect(firstKeyword("/* x */ update t set a = 1")).toBe("UPDATE");
  });
  it("spots destructive statements", () => {
    expect(isDestructive("DELETE FROM t")).toBe(true);
    expect(isDestructive("DELETE FROM t WHERE id = 1")).toBe(false);
    expect(isDestructive("drop table t")).toBe(true);
    expect(isDestructive("SELECT 1")).toBe(false);
  });
});
