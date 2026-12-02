/** What the pages are told about a person's GitHub, by
 *  `GET /auth/github/repositories` (#lib/server/github-link `accessFor`).
 *  Shared by the Worker, which answers, and the pages, which ask. */

/** What a typed `owner/name` must look like before it is sent to GitHub:
 *  GitHub's own alphabet for owners (no dot) and names, one slash, and a
 *  name that is not `.` or `..`. Anything else would change the path asked
 *  for: `../user` once passed a looser pattern and asked GitHub for
 *  `/user`. */
export const REPOSITORY_NAME = /^[A-Za-z0-9_-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

/** A repository the person may link, as the pages list it. */
export interface Pickable {
    /** GitHub's id, which a link form sends back. */
    readonly id: string;
    /** `owner/name`, for the person. */
    readonly fullName: string;
    /** Whether it is private. */
    readonly private: boolean;
}

/** An account the App is installed on: somewhere a new repository can be
 *  created and seen. */
export interface Account {
    /** The account's login: the owner of a repository created there. */
    readonly login: string;
    /** Whether the App sees every repository of the account, so a new one
     *  appears at once; when false, the person adds it on `settings`. */
    readonly all: boolean;
    /** The installation's settings on GitHub, where repositories are added. */
    readonly settings: string;
}

/** The person's GitHub as this browser's connection sees it. */
export type GitHubAccess =
    /** This browser holds no connection for this person: Connect GitHub. */
    | { readonly connected: false }
    | {
          readonly connected: true;
          /** The accounts the App is installed on, by login. */
          readonly accounts: readonly Account[];
          /** The repositories the person administers or maintains, wherever
           *  the App is installed, by name. */
          readonly repositories: readonly Pickable[];
          /** True when there may be more than are listed. */
          readonly truncated: boolean;
          /** Null, or a sentence saying GitHub did not answer; then both
           *  lists are empty. */
          readonly failed: string | null;
      };
