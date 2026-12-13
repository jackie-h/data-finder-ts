/**
 * The pattern of a LIKE for a GraphQL server: the model's escape (`!`) becomes the server's (backslash). The conversion of `%`, `_` and `!` is specced in
 * companies_string_scalar, which the GraphQL tests run (contains_a_percent..., starts_with_and_ends_with_an_underscore, ...); what no spec holds is a
 * backslash in the value, and an escape character at the end of the pattern.
 */
import { describe, it, expect } from 'vitest';
import { likeForServer } from '../src/datafinder/graphql-runner';

describe('for a GraphQL server', () => {
  it.each([
    ['back\\slash%', 'back\\\\slash%'],
    ['trailing!', 'trailing!'],
  ])('converts %s', (pattern, expected) => {
    expect(likeForServer(pattern)).toBe(expected);
  });
});
