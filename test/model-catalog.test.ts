import { describe, expect, it } from "vitest";
import {
  CATALOG_MAX_MODELS,
  CATALOG_MAX_MODELS_PER_PROVIDER,
  CATALOG_MAX_PROVIDERS,
  type CatalogProvider,
  ModelCatalogValidationError,
  mergeProviders,
  normalizeCatalog,
  parseStoredCatalog,
} from "../src/model-catalog/index.js";
import type { ModelProvider, ModelProviderModel } from "../src/model-providers/types.js";

const SOURCE = "https://models.dev/api.json";
const NOW_MS = Date.parse("2026-12-23T12:00:00.000Z");

function rawModel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "Model",
    limit: { context: 1000, output: 500 },
    ...overrides,
  };
}

function rawProvider(
  models: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { name: "Provider", models, ...overrides };
}

function catalogModel(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Model ${id}`,
    context: 1000,
    output: 500,
    attachment: false,
    reasoning: false,
    toolCall: false,
    ...overrides,
  };
}

function catalogProvider(
  id: string,
  models: Record<string, unknown>[],
  overrides: Record<string, unknown> = {},
): CatalogProvider {
  return { id, name: `Provider ${id}`, models: models as CatalogProvider["models"], ...overrides };
}

function customModel(id: string, overrides: Partial<ModelProviderModel> = {}): ModelProviderModel {
  return {
    id,
    limit: { context: 1000, output: 500 },
    ...overrides,
  };
}

function customProvider(
  id: string,
  models: ModelProviderModel[],
  overrides: Partial<ModelProvider> = {},
): ModelProvider {
  return {
    id,
    name: `Custom ${id}`,
    baseUrl: `https://${id}.example.test/v1`,
    models,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

function storedProvider(models: Record<string, unknown>[] = []) {
  return {
    id: "p",
    name: "Provider P",
    models,
  };
}

function storedModel(overrides: Record<string, unknown> = {}) {
  return {
    id: "m",
    name: "Model M",
    context: 1000,
    output: 500,
    attachment: false,
    reasoning: false,
    toolCall: false,
    ...overrides,
  };
}

function storedSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    source: SOURCE,
    etag: 'W/"abc"',
    fetchedAt: "2026-12-22T00:00:00.000Z",
    checkedAt: "2026-12-23T00:00:00.000Z",
    providers: [storedProvider([storedModel()])],
    ...overrides,
  };
}

function failureOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected function to throw");
}

describe("normalizeCatalog", () => {
  it("normalizes a valid catalog, sorting ids and ignoring unknown fields", () => {
    const raw = {
      zeta: rawProvider(
        {
          "z-2": rawModel({
            name: "  Zeta Two  ",
            limit: { context: 2000, output: 200, input: 10 },
            attachment: true,
            reasoning: false,
            tool_call: true,
            cost: { input: 1, output: 2 },
            modalities: { input: ["text"] },
          }),
          "z-1": rawModel({ name: "Zeta One", limit: { context: 1, output: 1 } }),
        },
        { name: "  Zeta  ", env: ["KEY"], doc: "https://example.test" },
      ),
      alpha: rawProvider(
        {
          b: rawModel({ name: "B", limit: { context: 10, output: 2 } }),
          a: rawModel({ name: "A", limit: { context: 20, output: 4 } }),
        },
        { name: "Alpha", options: { baseURL: "https://ignored.test" } },
      ),
    };
    const before = structuredClone(raw);

    const result = normalizeCatalog(raw);

    expect(raw).toEqual(before);
    expect(result.skippedProviders).toBe(0);
    expect(result.skippedModels).toBe(0);
    expect(result.providers).toEqual([
      {
        id: "alpha",
        name: "Alpha",
        models: [
          {
            id: "a",
            name: "A",
            context: 20,
            output: 4,
            attachment: false,
            reasoning: false,
            toolCall: false,
          },
          {
            id: "b",
            name: "B",
            context: 10,
            output: 2,
            attachment: false,
            reasoning: false,
            toolCall: false,
          },
        ],
      },
      {
        id: "zeta",
        name: "Zeta",
        models: [
          {
            id: "z-1",
            name: "Zeta One",
            context: 1,
            output: 1,
            attachment: false,
            reasoning: false,
            toolCall: false,
          },
          {
            id: "z-2",
            name: "Zeta Two",
            context: 2000,
            output: 200,
            attachment: true,
            reasoning: false,
            toolCall: true,
          },
        ],
      },
    ]);
  });

  it("accepts a minimal provider/model with fallback names and false catalog defaults", () => {
    const result = normalizeCatalog({
      p: { models: { m: { limit: { context: 1, output: 1_000_000_000 } } } },
    });
    expect(result).toEqual({
      providers: [
        {
          id: "p",
          name: "p",
          models: [
            {
              id: "m",
              name: "m",
              context: 1,
              output: 1_000_000_000,
              attachment: false,
              reasoning: false,
              toolCall: false,
            },
          ],
        },
      ],
      skippedProviders: 0,
      skippedModels: 0,
    });
  });

  it("skips malformed providers and models and returns their counts", () => {
    const result = normalizeCatalog({
      "bad/id": rawProvider({ m: rawModel() }),
      "bad id": rawProvider({ m: rawModel() }),
      notObject: null,
      noModels: { name: "No Models" },
      arrayModels: { name: "Array", models: [] },
      good: rawProvider({
        ok: rawModel(),
        "bad model": rawModel(),
        badContext: rawModel({ limit: { context: 0, output: 1 } }),
        badOutput: rawModel({ limit: { context: 1, output: 1_000_000_001 } }),
        missingLimit: { name: "Missing limit" },
        notObject: null,
      }),
    });

    expect(result.skippedProviders).toBe(5);
    expect(result.skippedModels).toBe(5);
    expect(result.providers).toEqual([
      {
        id: "good",
        name: "Provider",
        models: [
          {
            id: "ok",
            name: "Model",
            context: 1000,
            output: 500,
            attachment: false,
            reasoning: false,
            toolCall: false,
          },
        ],
      },
    ]);
  });

  it("trims ids, enforces id/composed bounds, and rejects control characters and prototype keys", () => {
    const longProvider = "p".repeat(128);
    const raw = {
      "  padded  ": rawProvider({ "  model  ": rawModel() }),
      [longProvider]: rawProvider({
        ["m".repeat(127)]: rawModel(),
        ["m".repeat(128)]: rawModel(),
      }),
      s: rawProvider({
        ["n".repeat(254)]: rawModel(),
        ["n".repeat(255)]: rawModel(),
        ["__proto__"]: rawModel(),
        constructor: rawModel(),
        prototype: rawModel(),
        "tab\tmodel": rawModel(),
        "del\u007fmodel": rawModel(),
      }),
      constructor: rawProvider({ m: rawModel() }),
      prototype: rawProvider({ m: rawModel() }),
      ["__proto__"]: rawProvider({ m: rawModel() }),
      "bad\u0001provider": rawProvider({ m: rawModel() }),
      "bad\u007fprovider": rawProvider({ m: rawModel() }),
      ["x".repeat(129)]: rawProvider({ m: rawModel() }),
    };

    const result = normalizeCatalog(raw);

    expect(result.providers.map((provider) => provider.id)).toEqual(["padded", longProvider, "s"]);
    expect(result.providers[0]?.models.map((model) => model.id)).toEqual(["model"]);
    expect(result.providers[1]?.models.map((model) => model.id)).toEqual(["m".repeat(127)]);
    expect(result.providers[2]?.models.map((model) => model.id)).toEqual(["n".repeat(254)]);
    expect(result.skippedProviders).toBe(6);
    expect(result.skippedModels).toBe(7);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("falls back and caps names for providers and models", () => {
    const longModelId = "m".repeat(240);
    const longName = "N".repeat(260);
    const result = normalizeCatalog({
      " provider-blank ": rawProvider({ m: rawModel({ name: "   " }) }, { name: "   " }),
      providerControl: rawProvider(
        {
          blank: rawModel({ name: "\u0000bad" }),
          control: rawModel({ name: "bad\u0085name" }),
          long: rawModel({ name: longName }),
          [longModelId]: { limit: { context: 1, output: 1 } },
        },
        { name: "Bad\u0007Provider" },
      ),
    });

    const blank = result.providers.find((provider) => provider.id === "provider-blank");
    expect(blank?.name).toBe("provider-blank");
    expect(blank?.models[0]?.name).toBe("m");

    const controlled = result.providers.find((provider) => provider.id === "providerControl");
    expect(controlled?.name).toBe("providerControl");
    const models = controlled?.models ?? [];
    expect(models.find((model) => model.id === "blank")?.name).toBe("blank");
    expect(models.find((model) => model.id === "control")?.name).toBe("control");
    expect(models.find((model) => model.id === "long")?.name).toBe("N".repeat(200));
    expect(models.find((model) => model.id === longModelId)?.name).toBe(longModelId.slice(0, 200));
  });

  it("accepts only positive finite integer limits in range", () => {
    const variants: Array<[string, Record<string, unknown>]> = [
      ["min", rawModel({ limit: { context: 1, output: 1 } })],
      ["max", rawModel({ limit: { context: 1_000_000_000, output: 1_000_000_000 } })],
      ["zero", rawModel({ limit: { context: 0, output: 1 } })],
      ["negative", rawModel({ limit: { context: 1, output: -1 } })],
      ["fraction", rawModel({ limit: { context: 1.5, output: 1 } })],
      ["tooHigh", rawModel({ limit: { context: 1, output: 1_000_000_001 } })],
      ["nan", rawModel({ limit: { context: Number.NaN, output: 1 } })],
      ["infinity", rawModel({ limit: { context: 1, output: Number.POSITIVE_INFINITY } })],
      ["string", rawModel({ limit: { context: "10", output: 1 } })],
      ["missing", rawModel({ limit: { output: 1 } })],
      ["limitNull", { limit: null }],
      ["limitArray", { limit: [] }],
    ];
    const result = normalizeCatalog({
      p: rawProvider(Object.fromEntries(variants)),
    });
    expect(result.providers[0]?.models.map((model) => model.id)).toEqual(["max", "min"]);
    expect(result.skippedModels).toBe(variants.length - 2);
  });

  it("keeps the first duplicate model id within a provider", () => {
    const result = normalizeCatalog({
      p: rawProvider({
        " m ": rawModel({ name: "First", limit: { context: 10, output: 1 } }),
        m: rawModel({ name: "Second", limit: { context: 20, output: 2 } }),
      }),
    });
    expect(result.providers[0]?.models).toHaveLength(1);
    expect(result.providers[0]?.models[0]).toMatchObject({
      id: "m",
      name: "First",
      context: 10,
    });
    expect(result.skippedModels).toBe(0);
  });

  it("normalizes absent, explicit true, explicit false, and non-boolean capability flags", () => {
    const result = normalizeCatalog({
      p: rawProvider({
        absent: rawModel(),
        explicitFalse: rawModel({ attachment: false, reasoning: false, tool_call: false }),
        explicitTrue: rawModel({ attachment: true, reasoning: true, tool_call: true }),
        nonBoolean: rawModel({ attachment: "true", reasoning: 1, tool_call: null }),
      }),
    });
    const models = new Map(result.providers[0]?.models.map((model) => [model.id, model]));
    expect(models.get("absent")).toMatchObject({
      attachment: false,
      reasoning: false,
      toolCall: false,
    });
    expect(models.get("explicitFalse")).toMatchObject({
      attachment: false,
      reasoning: false,
      toolCall: false,
    });
    expect(models.get("explicitTrue")).toMatchObject({
      attachment: true,
      reasoning: true,
      toolCall: true,
    });
    expect(models.get("nonBoolean")).toMatchObject({
      attachment: false,
      reasoning: false,
      toolCall: false,
    });
  });

  it("accepts exact provider and per-provider model cap boundaries", () => {
    const providerMap = Object.fromEntries(
      Array.from({ length: CATALOG_MAX_PROVIDERS }, (_, index) => [
        `p${String(index).padStart(4, "0")}`,
        rawProvider({ m: rawModel() }),
      ]),
    );
    expect(normalizeCatalog(providerMap).providers).toHaveLength(CATALOG_MAX_PROVIDERS);

    const modelMap = Object.fromEntries(
      Array.from({ length: CATALOG_MAX_MODELS_PER_PROVIDER }, (_, index) => [
        `m${String(index).padStart(4, "0")}`,
        rawModel(),
      ]),
    );
    expect(normalizeCatalog({ p: rawProvider(modelMap) }).providers[0]?.models).toHaveLength(
      CATALOG_MAX_MODELS_PER_PROVIDER,
    );
  });

  it("rejects the entire snapshot when provider, per-provider, or total model caps are exceeded", () => {
    const providersOver = Object.fromEntries(
      Array.from({ length: CATALOG_MAX_PROVIDERS + 1 }, (_, index) => [
        `p${String(index).padStart(4, "0")}`,
        rawProvider({ m: rawModel() }),
      ]),
    );
    expect(() => normalizeCatalog(providersOver)).toThrow(ModelCatalogValidationError);

    const modelsOver = Object.fromEntries(
      Array.from({ length: CATALOG_MAX_MODELS_PER_PROVIDER + 1 }, (_, index) => [
        `m${String(index).padStart(4, "0")}`,
        rawModel(),
      ]),
    );
    expect(() => normalizeCatalog({ p: rawProvider(modelsOver) })).toThrow(
      ModelCatalogValidationError,
    );

    const perProvider = CATALOG_MAX_MODELS_PER_PROVIDER;
    const totalProviders = Math.ceil((CATALOG_MAX_MODELS + 1) / perProvider);
    const sharedModel = rawModel();
    const sharedModels = Object.fromEntries(
      Array.from({ length: perProvider }, (_, index) => [
        `m${String(index).padStart(4, "0")}`,
        sharedModel,
      ]),
    );
    const totalOver = Object.fromEntries(
      Array.from({ length: totalProviders }, (_, index) => [
        `p${String(index).padStart(4, "0")}`,
        rawProvider(sharedModels),
      ]),
    );
    expect(() => normalizeCatalog(totalOver)).toThrow(ModelCatalogValidationError);
  });

  it("rejects invalid top-level shapes and zero valid providers with a typed error", () => {
    for (const invalid of [null, undefined, [], "catalog", 42] as unknown[]) {
      const error = failureOf(() => normalizeCatalog(invalid));
      expect(error).toBeInstanceOf(ModelCatalogValidationError);
      expect((error as ModelCatalogValidationError).code).toBe("invalid_catalog");
    }
    expect(() => normalizeCatalog({})).toThrow(ModelCatalogValidationError);
    expect(() => normalizeCatalog({ invalid: null })).toThrow(ModelCatalogValidationError);
    expect(() => normalizeCatalog({ invalid: { models: "not-an-object" } })).toThrow(
      ModelCatalogValidationError,
    );
  });
});

describe("mergeProviders", () => {
  it("overlays custom providers, converts custom models, and preserves catalog-only entries", () => {
    const catalog: CatalogProvider[] = [
      catalogProvider("zeta", [catalogModel("z-model", { name: "Catalog Z", toolCall: false })]),
      catalogProvider("shared", [catalogModel("catalog-model", { toolCall: false })], {
        name: "Catalog Shared",
      }),
    ];
    const custom: ModelProvider[] = [
      customProvider("new", [
        customModel("b", { name: "  Custom B  ", limit: { context: 20, output: 2 } }),
        customModel("a", {
          limit: { context: 10, output: 1 },
          attachment: true,
          reasoning: false,
          toolCall: false,
        }),
      ]),
      customProvider(
        "shared",
        [
          customModel("z", { limit: { context: 30, output: 3 } }),
          customModel("m", {
            name: "\u0000bad",
            limit: { context: 40, output: 4 },
            attachment: false,
            reasoning: true,
            toolCall: undefined,
          }),
        ],
        { name: "Custom Shared" },
      ),
    ];

    const merged = mergeProviders(catalog, custom);

    expect(merged.map((provider) => [provider.id, provider.name, provider.source])).toEqual([
      ["new", "Custom new", "custom"],
      ["shared", "Custom Shared", "custom"],
      ["zeta", "Provider zeta", "catalog"],
    ]);
    expect(merged[0]?.models.map((model) => model.id)).toEqual(["a", "b"]);
    expect(merged[0]?.models[0]).toEqual({
      id: "a",
      name: "a",
      context: 10,
      output: 1,
      attachment: true,
      reasoning: false,
      toolCall: false,
    });
    expect(merged[0]?.models[1]).toEqual({
      id: "b",
      name: "Custom B",
      context: 20,
      output: 2,
      attachment: false,
      reasoning: false,
      toolCall: true,
    });
    expect(merged[1]?.models).toEqual([
      {
        id: "m",
        name: "m",
        context: 40,
        output: 4,
        attachment: false,
        reasoning: true,
        toolCall: true,
      },
      {
        id: "z",
        name: "z",
        context: 30,
        output: 3,
        attachment: false,
        reasoning: false,
        toolCall: true,
      },
    ]);
    expect(merged[2]?.models[0]).toEqual(catalog[0]?.models[0]);
  });

  it("keeps the asymmetric toolCall default: catalog false, omitted custom true", () => {
    const merged = mergeProviders(
      [catalogProvider("cat", [catalogModel("m")])],
      [
        customProvider("cus", [
          customModel("omitted"),
          customModel("false", { toolCall: false }),
          customModel("true", { toolCall: true }),
        ]),
      ],
    );
    expect(merged.find((provider) => provider.id === "cat")?.models[0]?.toolCall).toBe(false);
    const customModels = new Map(
      merged.find((provider) => provider.id === "cus")?.models.map((model) => [model.id, model]),
    );
    expect(customModels.get("omitted")?.toolCall).toBe(true);
    expect(customModels.get("false")?.toolCall).toBe(false);
    expect(customModels.get("true")?.toolCall).toBe(true);
  });

  it("does not mutate inputs and returns deterministic sorted output", () => {
    const catalog: CatalogProvider[] = [
      catalogProvider("b", [catalogModel("b2"), catalogModel("b1")]),
      catalogProvider("a", [catalogModel("a1")]),
    ];
    const custom: ModelProvider[] = [
      customProvider("c", [customModel("c2"), customModel("c1")]),
      customProvider("a", [customModel("custom")]),
    ];
    const catalogBefore = structuredClone(catalog);
    const customBefore = structuredClone(custom);

    const first = mergeProviders(catalog, custom);
    const second = mergeProviders(catalog, custom);

    expect(first).toEqual(second);
    expect(first.map((provider) => provider.id)).toEqual(["a", "b", "c"]);
    expect(catalog).toEqual(catalogBefore);
    expect(custom).toEqual(customBefore);
    expect(first[0]?.models[0] === catalog[0]?.models[0]).toBe(false);
  });
});

describe("parseStoredCatalog", () => {
  it("parses a valid stored catalog", () => {
    const raw = storedSnapshot();
    const before = structuredClone(raw);
    const parsed = parseStoredCatalog(raw, SOURCE, NOW_MS);
    expect(parsed).toEqual(raw);
    expect(raw).toEqual(before);
  });

  it("accepts null etag and the maximum valid etag length", () => {
    expect(parseStoredCatalog(storedSnapshot({ etag: null }), SOURCE, NOW_MS)?.etag).toBeNull();
    const maxEtag = "e".repeat(1024);
    expect(parseStoredCatalog(storedSnapshot({ etag: maxEtag }), SOURCE, NOW_MS)?.etag).toBe(
      maxEtag,
    );
  });

  it("rejects source, version, and etag mismatches or invalid values", () => {
    expect(parseStoredCatalog(storedSnapshot(), "https://other.test/api.json", NOW_MS)).toBe(
      undefined,
    );
    expect(parseStoredCatalog(storedSnapshot({ source: 42 }), SOURCE, NOW_MS)).toBeUndefined();
    for (const version of [0, 2, "1", null, undefined]) {
      expect(parseStoredCatalog(storedSnapshot({ version }), SOURCE, NOW_MS)).toBeUndefined();
    }
    const invalidEtags: unknown[] = [
      "",
      42,
      {},
      "a".repeat(1025),
      "with\nnewline",
      "with\rcarriage",
      "with\ttab",
      "with\u007fdel",
      "caf\u00e9",
    ];
    for (const etag of invalidEtags) {
      expect(parseStoredCatalog(storedSnapshot({ etag }), SOURCE, NOW_MS)).toBeUndefined();
    }
  });

  it("rejects unparseable timestamps and clamps a future checkedAt to now", () => {
    for (const field of ["fetchedAt", "checkedAt"] as const) {
      for (const value of [
        "not-a-date",
        "Dec 23, 2026",
        "2026-12-23 00:00:00",
        "",
        42,
        null,
        undefined,
      ]) {
        expect(
          parseStoredCatalog(storedSnapshot({ [field]: value }), SOURCE, NOW_MS),
        ).toBeUndefined();
      }
    }

    const future = parseStoredCatalog(
      storedSnapshot({
        fetchedAt: "2026-12-22T00:00:00.000Z",
        checkedAt: "2027-01-01T00:00:00.000Z",
      }),
      SOURCE,
      NOW_MS,
    );
    expect(future?.fetchedAt).toBe("2026-12-22T00:00:00.000Z");
    expect(future?.checkedAt).toBe(new Date(NOW_MS).toISOString());

    const past = parseStoredCatalog(
      storedSnapshot({ checkedAt: "2026-12-23T11:59:59.000Z" }),
      SOURCE,
      NOW_MS,
    );
    expect(past?.checkedAt).toBe("2026-12-23T11:59:59.000Z");
  });

  it("rejects schema-invalid providers, models, and cap overflows", () => {
    expect(parseStoredCatalog(null, SOURCE, NOW_MS)).toBeUndefined();
    expect(parseStoredCatalog([], SOURCE, NOW_MS)).toBeUndefined();
    expect(parseStoredCatalog(storedSnapshot({ providers: [] }), SOURCE, NOW_MS)).toBeUndefined();
    expect(parseStoredCatalog(storedSnapshot({ providers: {} }), SOURCE, NOW_MS)).toBeUndefined();

    const invalidProviders: unknown[] = [
      [null],
      [{ id: "p" }],
      [{ ...storedProvider(), name: undefined }],
      [{ ...storedProvider(), models: undefined }],
      [{ ...storedProvider(), id: "bad/id" }],
      [{ ...storedProvider(), id: " padded " }],
      [{ ...storedProvider(), name: "Bad\nName" }],
      [{ ...storedProvider(), name: "n".repeat(201) }],
      [{ ...storedProvider(), models: "not-array" }],
      [storedProvider([storedModel({ id: "bad id" })]), storedProvider([storedModel()])],
      [storedProvider([storedModel()]), storedProvider([storedModel()])],
      [storedProvider([storedModel(), storedModel()])],
      [storedProvider([storedModel({ id: " padded " })])],
      [storedProvider([storedModel({ name: "" })])],
      [storedProvider([storedModel({ name: "bad\u0007name" })])],
      [storedProvider([storedModel({ context: 0 })])],
      [storedProvider([storedModel({ output: 1_000_000_001 })])],
      [storedProvider([storedModel({ context: 1.5 })])],
      [storedProvider([storedModel({ attachment: undefined })])],
      [storedProvider([storedModel({ reasoning: "true" })])],
      [storedProvider([storedModel({ toolCall: 1 })])],
    ];
    for (const providers of invalidProviders) {
      expect(parseStoredCatalog(storedSnapshot({ providers }), SOURCE, NOW_MS)).toBeUndefined();
    }

    const tooManyProviders = Array.from({ length: CATALOG_MAX_PROVIDERS + 1 }, (_, index) => ({
      id: `p${index}`,
      name: `Provider ${index}`,
      models: [storedModel()],
    }));
    expect(
      parseStoredCatalog(storedSnapshot({ providers: tooManyProviders }), SOURCE, NOW_MS),
    ).toBeUndefined();

    const tooManyModels = Array.from({ length: CATALOG_MAX_MODELS_PER_PROVIDER + 1 }, (_, index) =>
      storedModel({ id: `m${index}` }),
    );
    expect(
      parseStoredCatalog(
        storedSnapshot({ providers: [storedProvider(tooManyModels)] }),
        SOURCE,
        NOW_MS,
      ),
    ).toBeUndefined();

    const perProvider = CATALOG_MAX_MODELS_PER_PROVIDER;
    const providerCount = Math.ceil((CATALOG_MAX_MODELS + 1) / perProvider);
    const sharedModels = Array.from({ length: perProvider }, (_, index) =>
      storedModel({ id: `m${index}` }),
    );
    const totalOver = Array.from({ length: providerCount }, (_, index) => ({
      id: `p${index}`,
      name: `Provider ${index}`,
      models: sharedModels,
    }));
    expect(
      parseStoredCatalog(storedSnapshot({ providers: totalOver }), SOURCE, NOW_MS),
    ).toBeUndefined();
  });
});
