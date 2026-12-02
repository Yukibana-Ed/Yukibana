import * as z from 'zod';
import { assignmentSchema } from './assignment.js';
import { ideSchema } from './ide.js';
import { studentSchema } from './student.js';
import { teacherSchema } from './teacher.js';

export const SCHEMA_VERSION = 1;

const baseConfigSchema = z.object({
    $schema: z.string().optional().describe('The URL of this schema, for an editor to check the file with. The IDE and the CLI ignore it.'),
    version: z.literal(SCHEMA_VERSION),
});

export const fullStudentSchema = z.object({
    ...baseConfigSchema.shape,
    ...ideSchema.shape,
    ...assignmentSchema.shape,
    ...studentSchema.shape,
});
export type StudentConfig = z.infer<typeof fullStudentSchema>;

export const fullTeacherSchema = z.object({
    ...baseConfigSchema.shape,
    ...ideSchema.shape,
    ...assignmentSchema.shape,
    ...teacherSchema.shape,
});
export type TeacherConfig = z.infer<typeof fullTeacherSchema>;
