/**
 * SPDX-License-Identifier: MIT
 */
export { type AssignmentSettings, type Kind, type SubmissionSettings } from './assignment.js';
export { SCHEMA_VERSION, type StudentConfig, type TeacherConfig } from './common.js';
export { EXAM_SETTINGS_VERSION, examSettingsSchema, type ExamSettings } from './exam.js';
export { type Features, type IDESettings, type Layout, type Widgets } from './ide.js';
export { DEFAULT_STUDENT_SETTINGS, DEFAULT_TEACHER_SETTINGS, parseExamSettings, parseStudentSettings, parseTeacherSettings } from './parsing.js';
export { CONFIG_FILE, SRC_CONFIG_FILE, STUDENT_SCHEMA_URL, TEACHER_SCHEMA_URL } from './schema.js';
export { type TeacherSettings } from './teacher.js';
