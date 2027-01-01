// Free plan guard rails, in one place.

// Brevo's free plan sends 300 emails a day for the whole account, and sign-up codes need some of them.
// The per-build cap also stays under the Workers free limit of 50 outgoing requests per request.
export const EMAILS_PER_BUILD = 40
export const EMAILS_PER_COMPANY_PER_DAY = 100
export const BUILD_EMAILS_PER_DAY = 200 // all companies together

// R2's free 10 GB covers the whole service, so there is a cap per company and one for everybody.
// The rest is headroom for icons and abandoned files.
export const STORAGE_PER_COMPANY = 1024 ** 3 // 1 GB
export const STORAGE_TOTAL = 8 * 1024 ** 3 // 8 GB

export const UPLOAD_TTL = 60 * 60 // seconds an upload URL stays valid
