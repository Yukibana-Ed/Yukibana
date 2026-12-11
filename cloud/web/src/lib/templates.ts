import { REPOSITORY_NAME } from './github/types';
import type { Kind } from './kinds';

/** The template repositories a new project's repository can start from,
 *  each a GitHub template whose workflow publishes by the repository's
 *  link, with GitHub's OIDC token (docs/cloud/github.md). The pages open
 *  GitHub's own new-repository page for one, filled in
 *  (`newRepositoryUrl`); nothing here creates repositories, so the GitHub
 *  App needs no permission to.
 *
 *  A list in code rather than configuration: which templates exist is the
 *  same for every environment, and adding one is a reviewed change. A
 *  template belongs here only once its workflow has `permissions: id-token:
 *  write` and runs the Action without a token, or teachers would start from
 *  a repository that cannot publish.
 */

/** One recommended template. */
export interface Template {
    /** What the page calls it, such as "Scala 3 with sbt". */
    readonly name: string;
    /** The template repository on GitHub, as `owner/name`. */
    readonly repository: string;
    /** One sentence on what a repository made from it starts with. */
    readonly description: string;
    /** The kind of project its repository is: a project made from it is
     *  this kind. Null for a template the person typed (`templateOf`),
     *  whose kind nobody here knows: the page's kind field decides. */
    readonly kind: Kind | null;
}

/** The recommended templates, in the order the page shows them. */
export const TEMPLATES: readonly Template[] = [
    {
        name: 'Scala 3 with sbt',
        repository: 'Yukibana-Ed/scala-project-template',
        description: 'An sbt project with one Scala file, an assignment page and the publishing workflow.',
        kind: 'scala-sbt',
    },
];

/** Returns the template repository `text` names, as `owner/name` or its
 *  GitHub address (`https://github.com/owner/name`, with or without `.git`
 *  or a trailing slash), one of `TEMPLATES` when it is one of them (by
 *  name, whatever the case), else a template of unknown kind named by its
 *  `owner/name`; null when `text` names no repository. Whether GitHub has
 *  it, and as a template, is GitHub's to say: its new-repository page
 *  leaves out a template it cannot use. */
export function templateOf(text: string): Template | null {
    const name = text
        .trim()
        .replace(/^https:\/\/github\.com\//i, '')
        .replace(/\/$/, '')
        .replace(/\.git$/, '');
    if (!REPOSITORY_NAME.test(name)) return null;
    return TEMPLATES.find(t => t.repository.toLowerCase() === name.toLowerCase()) ?? { name, repository: name, description: '', kind: null };
}

/** A new repository, as the person chose it. */
export interface NewRepository {
    /** The template it starts from. */
    readonly template: Template;
    /** The account it goes under: a user's login or an organisation's. */
    readonly owner: string;
    /** Its name, already a valid GitHub name (`repositoryNameOf`). */
    readonly name: string;
    /** Whether only people given access may see it. A course repository
     *  holds hidden tests, so private is what the pages start with. */
    readonly private: boolean;
}

/** Returns `text` as a GitHub repository name: what GitHub would make of
 *  it, letters, digits, `.`, `_` and `-`, every other run of characters a
 *  single `-`, without leading or trailing dashes or dots, at most 100
 *  characters; `project` when nothing is left. */
export function repositoryNameOf(text: string): string {
    const name = text
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^[-.]+|[-.]+$/g, '')
        .slice(0, 100)
        .replace(/[-.]+$/g, '');
    return name === '' ? 'project' : name;
}

/** Returns GitHub's new-repository page for `r`, filled in with its
 *  template, owner, name, visibility and `description`, through the query
 *  parameters GitHub documents for that page (`template_owner`,
 *  `template_name`, `owner`, `name`, `visibility`, `description`); GitHub
 *  leaves out any it cannot use, such as an owner the person may not
 *  create repositories under, and the person can change every one there. */
export function newRepositoryUrl(r: NewRepository, description: string): string {
    const [templateOwner = '', templateName = ''] = r.template.repository.split('/');
    const url = new URL('https://github.com/new');
    url.searchParams.set('template_owner', templateOwner);
    url.searchParams.set('template_name', templateName);
    url.searchParams.set('owner', r.owner);
    url.searchParams.set('name', r.name);
    url.searchParams.set('visibility', r.private ? 'private' : 'public');
    if (description !== '') url.searchParams.set('description', description);
    return url.toString();
}
