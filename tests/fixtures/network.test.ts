import { test } from "bun:test";
test("network fixture must fail", async () => { await fetch("https://example.org"); });
