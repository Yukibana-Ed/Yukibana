import { test, expect } from 'vitest';
import { REPOSITORY_NAME } from '../src/lib/github/types';
import { KINDS } from '../src/lib/kinds';
import { TEMPLATES, newRepositoryUrl, repositoryNameOf, templateOf } from '../src/lib/templates';

test('every recommended template names a GitHub repository, once, and a kind of project', () => {
    expect(TEMPLATES.length).toBeGreaterThan(0);
    for (const t of TEMPLATES) {
        expect(t.repository).toMatch(REPOSITORY_NAME);
        expect(KINDS).toContain(t.kind);
    }
    expect(new Set(TEMPLATES.map(t => t.repository.toLowerCase())).size).toBe(TEMPLATES.length);
});

test("a teacher is sent to GitHub's own new-repository page, filled in with the template, the owner, the name and the visibility", () => {
    const template = { name: 'Scala', repository: 'Yukibana-Ed/scala-project-template', description: '', kind: 'scala-sbt' } as const;
    const url = new URL(newRepositoryUrl({ template, owner: 'heig-isc', name: 'warmup', private: true }, 'Warm-up exercise'));
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/new');
    expect(Object.fromEntries(url.searchParams)).toEqual({
        template_owner: 'Yukibana-Ed',
        template_name: 'scala-project-template',
        owner: 'heig-isc',
        name: 'warmup',
        visibility: 'private',
        description: 'Warm-up exercise',
    });
    expect(new URL(newRepositoryUrl({ template, owner: 'me', name: 'x', private: false }, '')).searchParams.has('description')).toBe(false);
});

test('a repository name is what GitHub would make of the text typed', () => {
    for (const [typed, name] of [
        ['warmup', 'warmup'],
        ['Hello, Scala!', 'Hello-Scala'],
        ['Übung 1', 'Ubung-1'],
        ['  .hidden.  ', 'hidden'],
        ['a.b_c-d', 'a.b_c-d'],
        ['***', 'project'],
        ['x'.repeat(120), 'x'.repeat(100)],
    ] as const)
        expect(repositoryNameOf(typed), typed).toBe(name);
});

test('any template repository can be typed, as owner/name or its address, and a recommended one is recognised with its kind', () => {
    expect(templateOf('heig-isc/rust-template')).toEqual({ name: 'heig-isc/rust-template', repository: 'heig-isc/rust-template', description: '', kind: null });
    expect(templateOf(' https://github.com/heig-isc/rust-template.git ')?.repository).toBe('heig-isc/rust-template');
    expect(templateOf('https://github.com/yukibana-ed/Scala-Project-Template/')).toBe(TEMPLATES.find(t => t.repository === 'Yukibana-Ed/scala-project-template'));
    for (const bad of ['', 'heig-isc', 'a/b/c', '../user', 'https://evil.example/a/b']) expect(templateOf(bad), bad).toBeNull();
});
