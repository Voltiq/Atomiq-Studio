import type { ConnectionColor, Engine } from "../lib/types";
import { cx } from "../lib/utils";

const CODES: Record<Engine, string> = {
  mariadb: "Ma",
  mysql: "My",
  postgres: "Pg",
  sqlite: "Lt",
  duckdb: "Dk",
  mssql: "Ms",
};

/**
 * A small tile naming the engine. The connection's colour tag shows as a
 * ring, so production and test connections can be told apart at a glance.
 */
export function EngineMark({ engine, color = "none", size = "small" }: { engine: Engine; color?: ConnectionColor; size?: "small" | "large" }) {
  return (
    <span className={cx("engine-mark", `engine-${engine}`, size === "large" && "is-large", color !== "none" && `tag-${color}`)} aria-hidden="true">
      {CODES[engine]}
    </span>
  );
}
