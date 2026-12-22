/** Keys that name the same source as another key. A report on the other key covers them. */
export const REPORTED_AS = new Map(
  Object.entries({
    "javascript.builtins.Intl": "javascript.builtins.Intl.NumberFormat.NumberFormat",
    "javascript.builtins.Intl.Segments": "javascript.builtins.Intl.Segmenter.segment",
    "javascript.functions.arrow_functions.trailing_comma":
      "javascript.grammar.trailing_commas.trailing_commas_in_functions",
    "javascript.functions.method_definitions.async_methods": "javascript.operators.async_function",
    "javascript.functions.rest_parameters.destructuring":
      "javascript.operators.destructuring.rest_in_objects",
    "javascript.operators.function.trailing_comma":
      "javascript.grammar.trailing_commas.trailing_commas_in_functions",
    "javascript.operators.object_initializer.spread_properties":
      "javascript.operators.spread.spread_in_object_literals",
    "javascript.regular_expressions.character_escape.unicode": "javascript.builtins.RegExp.unicode",
    "javascript.regular_expressions.named_backreference":
      "javascript.regular_expressions.named_capturing_group",
    "javascript.statements.for_await_of": "javascript.statements.async_generator_function",
    "javascript.statements.for_of.async_iterators":
      "javascript.statements.async_generator_function",
    "javascript.statements.function.trailing_comma_in_parameters":
      "javascript.grammar.trailing_commas.trailing_commas_in_functions",
    "javascript.statements.generator_function.trailing_comma_in_parameters":
      "javascript.grammar.trailing_commas.trailing_commas_in_functions",
  }),
);

/**
 * Keys that no rule reports, by the reason. A pattern also excuses the next key of its family, so
 * its reason must hold for every key that can match.
 */
export const UNDETECTED_KEYS = [
  {
    reason: "The engine decides this. The source is the same with and without support.",
    keys: [
      /\.serializable_object$/,
      /\.(configurable_true|inferred_names|prototype_accessor|escaping)$/,
      /\.IntlLegacyConstructedSymbol$/,
      /\.http_errors_not_cached$/,
      /^javascript\.builtins\.Array\.sort\.stable_sorting$/,
      /^javascript\.builtins\.Atomics\.Atomic_operations_on_non_shared_buffers$/,
      /^javascript\.builtins\.Function\.toString\.toString_revision$/,
      /^javascript\.builtins\.JSON\.json_superset$/,
      /^javascript\.builtins\.JSON\.stringify\.well_formed_stringify$/,
      /^javascript\.builtins\.Promise\.incumbent_settings_object_tracking$/,
      /^javascript\.builtins\.Symbol\.toStringTag\.dom_objects$/,
      /^javascript\.functions\.method_definitions\.generator_methods_not_constructable$/,
      /^javascript\.statements\.for_of\.closing_iterators$/,
    ],
  },
  {
    reason: "This depends on where the module runs, which one file does not show.",
    keys: [/\.import\.(worker|service_worker|worklet)_support$/],
  },
  {
    reason: "The language calls this method. Code that names its symbol is reported for `Symbol`.",
    keys: [/\.@@\w+$/],
  },
  {
    reason: "This is an interface that a program implements, with no name to refer to.",
    keys: [/^javascript\.builtins\.AsyncIterator$/],
  },
  {
    reason: "Not checked yet: the key is about an argument of an older method or constructor.",
    keys: [
      /\.(locales|options)_parameter$/,
      /\.iana_time_zone_names$/,
      /\.options_parameter\.options_\w+_parameter\.\w+$/,
      /\.(constructor_without_parameters|iterable_allowed|iterable_in_constructor)$/,
      /\.symbol_as_(keys|target)$/,
      /^javascript\.builtins\.Date\.UTC\.optional_monthIndex$/,
      /^javascript\.builtins\.Intl\.NumberFormat\.format\.number_parameter-string_decimal$/,
    ],
  },
  {
    reason: "Not checked yet: older engines accept this in sloppy mode with other semantics.",
    keys: [/^javascript\.functions\.block_level_functions$/],
  },
  {
    reason: "Not checked yet: the data gives this a later date than the broader key we report.",
    keys: [
      /^javascript\.operators\.generator_function\.trailing_comma$/,
      /^javascript\.statements\.class$/,
    ],
  },
];
