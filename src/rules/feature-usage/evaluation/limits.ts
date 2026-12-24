/**
 * The bounds of an evaluation. Past each of them the evaluator says that it gave up: the declared
 * types answer for the code that did not run, and what that code can write becomes unknown.
 */

/** How many expressions, statements, calls and writes an evaluation takes. */
export const maxSteps = 4500;
/** How many syntax nodes a region can have. The median evaluation takes 2.5 steps for each. */
export const maxRegionSize = maxSteps / 2.5;
/** How many expressions can stand for the object of a region. */
export const maxUses = 300;
/** How many property names can hold the object of a region. */
export const maxNames = 9;
/** How often a region is collected again after its run found another name for an object. */
export const maxAttempts = 3;
/** How often a region looks for the callers and the writes of what it has. */
export const maxGrowth = 40;
/** How many expressions a value is followed back through. */
export const maxSources = 100;
/** How many places change the member of an object that may be the one in question. */
export const maxStrangers = 20;
/** How often one function runs, apart from the calls that come from outside the region. */
export const maxRuns = 24;
/** How often a loop, or the calls from outside, run until what still changes becomes unknown. */
export const maxRounds = 6;
/** How often one `await` interrupts a function on some of its paths. */
export const maxWaits = 2;
/** How many calls, and how many expressions and statements, can be under way. */
export const maxCallDepth = 16;
export const maxNesting = 200;
/** How many alternatives a variable, a member or an expression holds. */
export const maxAlternatives = 8;
/** How many elements of an array are known. */
export const maxElements = 32;
/** The longest function, in statements, that runs only because the region calls it. */
export const maxBriefBody = 2;
