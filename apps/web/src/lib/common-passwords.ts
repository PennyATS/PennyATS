/*
 * A short list of the passwords people choose most (#234). It is a floor, not a breach database:
 * it stops the obvious choices, and `isWeakPassword` also catches their usual mutations
 * ("Password123!", "p@ssw0rd"). Entries are lowercase. Whole passwords are at least 8
 * characters (the shortest allowed minimum), plus a few shorter bases. Self-hosters who want a
 * bigger list can replace it.
 */
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  // Short bases: only matter once trailing digits and symbols are stripped ("Letmein123!!").
  "letmein", "welcome", "monkey", "dragon", "shadow", "master", "hunter", "summer", "winter", "spring",
  "autumn", "admin", "qwerty", "secret", "login", "iloveyou", "sunshine", "princess", "football", "baseball",
  "superman", "batman", "charlie", "jordan", "michael", "jessica", "ashley", "trustno", "freedom", "whatever",
  "company", "recruit", "hiring", "career", "access", "default", "changeme", "test", "tester", "guest", "user",
  "password", "passw0rd", "p@ssword", "p@ssw0rd", "password1", "password12", "password123", "password1234",
  "pass1234", "pass12345", "passw0rd1", "mypassword", "mypassword1", "mypass123", "yourpassword", "newpassword",
  "letmein1", "letmein123", "letmein12", "welcome1", "welcome123", "welcome12", "welcome01", "welcome2020",
  "welcome2021", "welcome2022", "welcome2023", "welcome2024", "welcome2025", "welcome2026", "changeme", "changeme1",
  "changeme123", "change123", "changethis", "default123", "secret123", "secret12", "supersecret", "topsecret",
  "adminadmin", "admin1234", "admin12345", "admin123456", "administrator", "administrator1", "rootroot", "root1234",
  "qwertyui", "qwertyuiop", "qwerty12", "qwerty123", "qwerty1234", "qwerty12345", "qwertyuiop1", "qwertyuiop123",
  "asdfghjk", "asdfghjkl", "asdfghjkl1", "asdf1234", "asdfasdf", "zxcvbnm1", "zxcvbnm123", "zxcvbnmasdf",
  "1q2w3e4r", "1q2w3e4r5t", "1qaz2wsx", "1qaz2wsx3edc", "q1w2e3r4", "q1w2e3r4t5", "qazwsxedc", "qazwsx123",
  "12345678", "123456789", "1234567890", "12345678910", "123123123", "1231231234", "123456123456", "12341234",
  "11111111", "111111111", "1111111111", "00000000", "000000000", "0000000000", "88888888", "99999999",
  "987654321", "9876543210", "87654321", "76543210", "abcd1234", "abcd12345", "abcdefgh", "abcdefghi",
  "abcdefghij", "abc12345", "abc123456", "aaaaaaaa", "iloveyou", "iloveyou1", "iloveyou123", "iloveyou2",
  "iloveu123", "ilovemyself", "ilovemyfamily", "loveyou1", "lovelove", "sunshine", "sunshine1", "sunshine123",
  "princess", "princess1", "princess123", "football", "football1", "football123", "baseball", "baseball1",
  "basketball", "basketball1", "soccer12", "hockey12", "superman", "superman1", "batman123", "spiderman",
  "starwars", "starwars1", "pokemon1", "pokemon123", "dragon12", "dragon123", "dragonball", "monkey123",
  "monkey12", "shadow12", "shadow123", "master12", "master123", "mustang1", "michael1", "jennifer",
  "jessica1", "charlie1", "charlie123", "daniel123", "thomas123", "andrew123", "matthew1", "jordan23",
  "jordan123", "hunter12", "hunter123", "harley123", "ranger12", "buster12", "tigger12", "summer12",
  "summer123", "summer2020", "summer2021", "summer2022", "summer2023", "summer2024", "summer2025", "winter12",
  "winter123", "winter2020", "winter2021", "winter2022", "winter2023", "winter2024", "winter2025", "spring123",
  "spring2024", "spring2025", "autumn123", "fall2024", "january1", "february1", "december1", "october1",
  "september1", "monday123", "friday123", "sunday123", "company1", "company123", "business1", "business123",
  "recruiter", "recruiter1", "recruiter123", "recruiting", "recruiting1", "hiring123", "hiringmanager", "interviewer",
  "interview1", "interview123", "candidate1", "candidate123", "employee1", "employee123", "workplace", "working123",
  "freedom1", "trustno1", "trustno12", "whatever", "whatever1", "whatever123", "nothing123", "something",
  "somebody1", "everything", "computer", "computer1", "computer123", "internet", "internet1", "internet123",
  "login123", "login1234", "logmein1", "access123", "access1234", "accessgranted", "security1", "security123",
  "cookie123", "banana123", "orange123", "purple123", "yellow123", "silver123", "golden123", "diamond1",
  "chocolate", "chocolate1", "butterfly", "butterfly1", "rainbow1", "rainbow123", "flower123", "cheese123",
  "pepper123", "ginger123", "coffee123", "samsung1", "iphone123", "android1", "windows1", "windows10",
  "microsoft", "microsoft1", "google123", "facebook1", "facebook123", "twitter123", "linkedin1", "linkedin123",
  "youtube123", "amazon123", "mercedes", "ferrari1", "corvette", "porsche911", "marlboro", "metallica",
  "nirvana1", "lakers123", "yankees1", "yankees123", "cowboys1", "steelers", "chelsea1", "arsenal1",
  "liverpool", "liverpool1", "manchester", "barcelona", "barcelona1", "realmadrid", "california", "california1",
  "newyork1", "newyork123", "chicago1", "houston1", "boston123", "america1", "america123", "canada123",
  "p4ssw0rd", "pa55word", "pa$$word", "passwort", "contrasena", "motdepasse", "123qweasd", "qweasdzxc",
  "qweasdzxc123", "qwe123456", "qwerty321", "asd123456", "zaq12wsx", "zaq1zaq1", "xsw23edc", "1qazxsw2",
]);

/** Keyboard rows and runs: a password that is only a stretch of one of these is trivially guessed. */
export const SEQUENCES: readonly string[] = [
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789012",
  "qwertyuiopasdfghjklzxcvbnm",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm",
  "1234567890-=",
];
