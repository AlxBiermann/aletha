// The scratch app of the drive-db feature: `node app.mjs <file> <sql>` runs SQL on a SQLite file.
import { DatabaseSync } from "node:sqlite";

const [file, sql] = process.argv.slice(2);
const db = new DatabaseSync(file);
db.exec(sql);
db.close();
