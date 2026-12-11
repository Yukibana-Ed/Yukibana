import * as z from 'zod';
import { globs, on } from './types.js';

const KiB = 1024;
const MiB = 1024 * KiB;

/** The largest submission accepted when the file does not say. A source
 *  tree without build output is well under a megabyte; the cap is for the
 *  student who tars up `target/`. */
export const DEFAULT_MAX_BYTES = 32 * MiB;

/** What `submission.filename` is when the file does not say. */
export const DEFAULT_SUBMISSION_FILENAME = 'submission.tar.gz';

/** Every project kind this version knows: the build system a project uses, which decides its build output.
 *  `typescript-node` is a TypeScript program run by Node.js, in a terminal; `typescript-web` is a page in TypeScript
 *  served by Vite into the IDE's Preview (a p5.js sketch in the starter, any library in another). Both are npm
 *  projects, whose `node_modules` the IDE installs with the Node.js it manages; what Run and Run Tests start is the
 *  project's `package.json`'s to say, not the kind's. */
export const KINDS = ['rust-cargo', 'scala-sbt', 'typescript-node', 'typescript-web'] as const;

/** A project kind, one of `KINDS`. */
export type Kind = (typeof KINDS)[number];

export const projectIdSchema = z.uuidv7('must be a project id, a uuidv7').toLowerCase();

const submissionSchema = z
    .object({
        include: globs.nullable().default(null).describe('When present, only paths matching these globs are submitted, and yukibana.json always.'),
        exclude: globs.default([]).describe("Globs never submitted, on top of the history, the IDE's state, node_modules and the kind's build output, which never are."),
        respectGitignore: on.describe("Whether what the project's .gitignore files ignore is left out of a submission too, as git would leave it out of a commit."),
        target: z
            .string()
            .default('cloud')
            .describe('Where the IDE sends a submission: cloud, the registry, or file, an archive the student saves. The CLI always sends to the registry.'),
        filename: z
            .string()
            .refine((name: string) => name !== '' && !/[/\\]/.test(name), 'must be a file name, without a directory')
            .default(DEFAULT_SUBMISSION_FILENAME)
            .describe('What yukibana pack calls the archive it writes. The bytes are always a gzipped tar, whatever the name says.'),
        maxBytes: z
            .int()
            .positive()
            .default(DEFAULT_MAX_BYTES)
            .describe('The largest submission this project expects, in bytes. The registry has its own cap above which this cannot go.'),
    })
    .describe('What a submission from this folder holds, and where the IDE sends it.');
export type SubmissionSettings = z.infer<typeof submissionSchema>;

export const assignmentSchema = z.object({
    projectId: projectIdSchema
        .nullable()
        .default(null)
        .describe(
            "Written by yukibana build and publish into the starter's copy of this file: the registry project a submission from this folder goes to. A course repository leaves it out.",
        ),
    kind: z.enum(KINDS).nullable().optional().describe('The build system. Chooses the build output no archive carries and the manifest checks the build makes.'),
    submission: submissionSchema.prefault({}),
});
export type AssignmentSettings = z.infer<typeof assignmentSchema>;
