import * as z from 'zod';

export const studentSchema = z.object({
    releaseId: z
        .uuid('must be a release id, a uuid')
        .toLowerCase()
        .optional()
        .describe(
            "Written by yukibana build and publish into the starter's copy of this file: the release this starter is, chosen before the upload so the release row has the same id. A submission sends it, so a teacher can tell which release it started from. A course repository leaves it out.",
        ),
});
export type StudentSettings = z.infer<typeof studentSchema>;
