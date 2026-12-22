import { expect, test } from 'vitest';
import { credentialProblem, s3Bucket, s3Failure, spacesAsPercent20 } from '../src/lib/server/storage';

const r2 = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';
const keyId = 'a'.repeat(32);
const secret = 'b'.repeat(64);

test('R2 credentials of the right shape pass', () => {
    expect(credentialProblem({ endpoint: r2, accessKeyId: keyId, secretAccessKey: secret })).toBeNull();
});

test('the token value pasted as the access key id is named for what it probably is', () => {
    const problem = credentialProblem({ endpoint: r2, accessKeyId: 'x'.repeat(53), secretAccessKey: secret });
    expect(problem).toContain('S3_ACCESS_KEY_ID is 53 characters');
    expect(problem).toContain('token value');
});

test('a secret of the wrong shape is caught too', () => {
    expect(credentialProblem({ endpoint: r2, accessKeyId: keyId, secretAccessKey: 'short' })).toContain('S3_SECRET_ACCESS_KEY is 5 characters');
});

test('a local bucket, whose keys have no fixed shape, is not checked', () => {
    expect(credentialProblem({ endpoint: 'http://127.0.0.1:9000', accessKeyId: 'rustfsadmin', secretAccessKey: 'rustfsadmin' })).toBeNull();
});

test('an S3 error reaches a person as its code and message, not as XML', () => {
    const body = '<?xml version="1.0" encoding="UTF-8"?><Error><Code>InvalidArgument</Code><Message>Credential access key has length 53, should be 32</Message></Error>';
    expect(s3Failure('PUT starters/x.tar.gz', 400, body)).toBe('storage: PUT starters/x.tar.gz answered 400 (InvalidArgument: Credential access key has length 53, should be 32)');
    expect(s3Failure('GET k', 502, 'Bad gateway')).toBe('storage: GET k answered 502');
});

test('a presigned download writes the spaces of its file name as %20, which every bucket reads as a space', async () => {
    const bucket = s3Bucket({
        endpoint: 'http://127.0.0.1:9000',
        publicEndpoint: 'http://localhost:9000',
        bucket: 'b',
        region: 'us-east-1',
        accessKeyId: 'k',
        secretAccessKey: 's',
    });
    const url = await bucket.presignGet('starters/p/a+b.tar.gz' as never, 60, 'my work.tar.gz');
    expect(url.search).not.toContain('+');
    expect(url.search).toContain('attachment%3B%20filename%3D%22my%20work.tar.gz%22');
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment; filename="my work.tar.gz"');
    expect(url.pathname).toBe('/b/starters/p/a%2Bb.tar.gz');
});

test('only the query of a URL changes, and a URL without one not at all', () => {
    expect(spacesAsPercent20('http://h/a+b?x=1+2&y=3%2B4')).toBe('http://h/a+b?x=1%202&y=3%2B4');
    expect(spacesAsPercent20('http://h/a+b')).toBe('http://h/a+b');
});
