import { certificateCode } from "@/domain/certificateCode";
import type {
  Appointment,
  ActivityEntry,
  Assignment,
  Certificate,
  Comment,
  ContentBlock,
  Course,
  Db,
  Enrollment,
  Lesson,
  Mentorship,
  MentorshipMessage,
  MessageReport,
  Module,
  Notification,
  Payment,
  Resource,
  Review,
  User,
} from "@/domain/types";
import { dayKey } from "@/domain/selectors";
import { COURSE_DEFS, type CourseDef } from "./courses";

import { DB_VERSION } from "../version";

/** Générateur pseudo-aléatoire déterministe : la démo est identique à chaque réinitialisation. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 24 * 3600 * 1000;

const DEFAULT_PREFS = {
  courseUpdates: true,
  learningReminders: true,
  mentoring: true,
  promotions: false,
  newsletter: true,
};

const FIRST_NAMES = [
  "Lucas",
  "Emma",
  "Hugo",
  "Léa",
  "Nathan",
  "Chloé",
  "Louis",
  "Manon",
  "Jules",
  "Camille",
  "Gabriel",
  "Inès",
  "Arthur",
  "Jade",
  "Raphaël",
  "Louise",
  "Adam",
  "Alice",
  "Paul",
  "Lina",
  "Ethan",
  "Rose",
  "Noah",
  "Anna",
  "Tom",
  "Zoé",
  "Théo",
  "Mila",
  "Sacha",
  "Ambre",
  "Mathis",
  "Julia",
  "Nolan",
  "Sarah",
  "Yanis",
  "Lou",
  "Enzo",
  "Eva",
  "Victor",
  "Nina",
  "Maël",
  "Agathe",
  "Aaron",
  "Margaux",
  "Samuel",
  "Clara",
  "Malo",
  "Iris",
];
const LAST_NAMES = [
  "Martin",
  "Bernard",
  "Petit",
  "Dubois",
  "Moreau",
  "Laurent",
  "Simon",
  "Michel",
  "Lefèvre",
  "Leroy",
  "Roux",
  "David",
  "Bertrand",
  "Morel",
  "Fournier",
  "Girard",
  "Bonnet",
  "Dupuis",
  "Lambert",
  "Fontaine",
  "Rousseau",
  "Vincent",
  "Muller",
  "Faure",
  "André",
  "Mercier",
  "Blanc",
  "Guérin",
  "Boyer",
  "Garnier",
];
const CITIES = [
  "Paris",
  "Lyon",
  "Marseille",
  "Toulouse",
  "Nantes",
  "Lille",
  "Bordeaux",
  "Rennes",
  "Strasbourg",
  "Montpellier",
];

const COMMENT_BODIES = [
  "Très clair, merci ! Est-ce que les exemples sont disponibles quelque part ?",
  "J'ai bloqué sur la deuxième partie, mais la reformulation à la fin m'a débloqué.",
  "À quelle minute aborde-t-on la partie pratique ?",
  "Super leçon. Un petit résumé écrit serait un vrai plus pour réviser.",
  "Je recommande de refaire l'exercice une deuxième fois sans regarder la correction.",
  "Merci pour les ressources, la documentation officielle est bien choisie.",
];

const REVIEW_BODIES: Record<number, string> = {
  5: "Excellent cours, clair et bien rythmé. Les exercices aident vraiment à progresser.",
  4: "Très bon cours. Quelques passages mériteraient un peu plus d'exemples.",
  3: "Cours correct, mais certaines leçons vont trop vite.",
  2: "Le contenu est intéressant mais trop dense pour un débutant.",
  1: "Je n'ai pas trouvé ce que j'attendais.",
};

/** Notes entières dont la moyenne vaut `target` à une décimale près (même calcul que le seed de l'API). */
export function reviewRatings(target: number, count: number): number[] {
  const total = Math.max(count, Math.min(5 * count, Math.round(target * count)));
  const base = Math.floor(total / count);
  const extra = total % count;
  return [...Array<number>(extra).fill(Math.min(5, base + 1)), ...Array<number>(count - extra).fill(base)];
}

function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "");
}

function person(
  id: string,
  firstName: string,
  lastName: string,
  role: User["role"],
  joinedAt: Date,
  lastActiveAt: Date,
  extra: Partial<User> = {},
): User {
  return {
    id,
    firstName,
    lastName,
    email: `${slugify(firstName)}.${slugify(lastName)}@example.com`,
    role,
    status: "active",
    joinedAt: joinedAt.toISOString(),
    lastActiveAt: lastActiveAt.toISOString(),
    bio: "",
    location: "France",
    interests: [],
    preferences: { ...DEFAULT_PREFS },
    ...extra,
  };
}

function lessonContent(def: CourseDef, title: string, type: Lesson["type"], index: number): ContentBlock[] {
  const t = def.takeaways;
  const pick = (offset: number) => t[(index + offset) % t.length];
  const intro: ContentBlock = {
    type: "paragraph",
    text: `Cette leçon du cours « ${def.title} » s'appuie sur un exemple concret que vous pourrez reproduire pas à pas.`,
  };
  if (type === "reading") {
    const blocks: ContentBlock[] = [
      intro,
      { type: "heading", text: "L'essentiel" },
      {
        type: "paragraph",
        text: `${pick(0)}. Gardez ce principe en tête : il revient dans toutes les situations pratiques du cours.`,
      },
      { type: "list", items: [pick(1), pick(2), pick(3)] },
    ];
    if (def.code)
      blocks.push(
        { type: "heading", text: "Exemple" },
        { type: "code", ...def.code, code: def.code.snippet },
      );
    blocks.push({
      type: "callout",
      text: `À retenir : ${pick(4).charAt(0).toLowerCase()}${pick(4).slice(1)}.`,
    });
    return blocks;
  }
  if (type === "exercise") {
    return [
      {
        type: "paragraph",
        text: `Mettez en pratique ce que vous avez vu dans ce module : « ${title.replace(/^(Exercice|Projet final) : /, "")} ».`,
      },
      { type: "heading", text: "Consignes" },
      {
        type: "list",
        items: [
          "Lisez l'énoncé en entier avant de commencer.",
          "Rédigez votre réponse dans la zone prévue, en expliquant votre démarche.",
          "Comparez ensuite avec les points clés de la correction.",
        ],
      },
      {
        type: "callout",
        text: `Critère de réussite : ${pick(0).charAt(0).toLowerCase()}${pick(0).slice(1)}.`,
      },
    ];
  }
  return [
    intro,
    { type: "heading", text: "Points clés" },
    { type: "list", items: [pick(0), pick(1), pick(2)] },
  ];
}

function lessonResources(def: CourseDef, lessonId: string, type: Lesson["type"]): Resource[] {
  if (type === "quiz") return [];
  const resources: Resource[] = [
    {
      id: `${lessonId}-slides`,
      name: "Support de cours (PDF)",
      kind: "pdf",
      url: "/demo-resources/support-de-cours.pdf",
      sizeLabel: "2 ko",
    },
  ];
  if (def.code) {
    resources.push({
      id: `${lessonId}-code`,
      name: "Code source des exemples",
      kind: "zip",
      url: "/demo-resources/exemples.zip",
      sizeLabel: "1 ko",
    });
  }
  resources.push({
    id: `${lessonId}-docs`,
    name: "Documentation officielle",
    kind: "link",
    url: def.docsUrl,
  });
  return resources;
}

function buildCourse(def: CourseDef, now: Date) {
  const modules: Module[] = [];
  const lessons: Lesson[] = [];
  let lessonIndex = 0;
  def.modules.forEach((m, mi) => {
    const moduleId = `${def.id}-m${mi + 1}`;
    const lessonIds: string[] = [];
    m.lessons.forEach(([title, type, durationMin], li) => {
      const id = `${def.id}-m${mi + 1}-l${li + 1}`;
      lessonIds.push(id);
      const quiz =
        type === "quiz"
          ? Array.from({ length: Math.min(3, def.quiz.length) }, (_, qi) => {
              const q = def.quiz[(lessonIndex + qi) % def.quiz.length];
              return { ...q, id: `${id}-q${qi + 1}` };
            })
          : [];
      lessons.push({
        id,
        courseId: def.id,
        moduleId,
        title,
        type,
        durationMin,
        summary:
          type === "quiz"
            ? `Vérifiez vos acquis avec ${quiz.length} questions. Il faut au moins 70 % de bonnes réponses pour valider la leçon.`
            : `${def.takeaways[lessonIndex % def.takeaways.length]}. Cette leçon vous montre comment l'appliquer.`,
        content: type === "quiz" ? [] : lessonContent(def, title, type, lessonIndex),
        quiz,
        resources: lessonResources(def, id, type),
      });
      lessonIndex += 1;
    });
    modules.push({ id: moduleId, courseId: def.id, title: m.title, lessonIds });
  });

  const created = new Date(now.getTime() - (def.ageMonths * 30 + 20) * DAY);
  const published = new Date(now.getTime() - def.ageMonths * 30 * DAY - 2 * DAY);
  const course: Course = {
    id: def.id,
    title: def.title,
    subtitle: def.subtitle,
    description: def.description,
    category: def.category,
    level: def.level,
    tags: def.tags,
    priceEur: def.priceEur,
    status: def.status,
    instructorId: def.instructorId,
    moduleIds: modules.map((m) => m.id),
    objectives: def.objectives,
    coverUrl: `/images/courses/${def.id}.svg`,
    rating: def.rating,
    reviewCount: def.reviewCount,
    createdAt: created.toISOString(),
    updatedAt: (def.status === "published" ? published : new Date(now.getTime() - 3 * DAY)).toISOString(),
    publishedAt: def.status === "published" ? published.toISOString() : undefined,
  };
  return { course, modules, lessons };
}

/** Construit le jeu de données initial, daté par rapport à `now`. */
export function buildSeed(now: Date = new Date()): Db {
  const rand = mulberry32(20260208);
  const ago = (days: number, hours = 10) => {
    const d = new Date(now.getTime() - days * DAY);
    d.setHours(hours, Math.floor(rand() * 60), 0, 0);
    return d;
  };

  // ---------- Personnes ----------
  const users: User[] = [
    person("u-marie", "Marie", "Dupont", "learner", ago(330), ago(0, 9), {
      bio: "Passionnée de données et d'apprentissage continu. En reconversion vers la data science.",
      location: "Paris",
      interests: ["Data Science", "Python", "Machine learning", "Design UX"],
    }),
    person("u-jean", "Jean", "Martin", "instructor", ago(700), ago(1), {
      bio: "Docteur en statistique, formateur en data science et en IA depuis dix ans.",
      location: "Lyon",
      interests: ["Data Science", "Intelligence artificielle"],
    }),
    person("u-sophie", "Sophie", "Bernard", "instructor", ago(600), ago(2), {
      location: "Nantes",
      bio: "Designer UX, ancienne responsable design produit.",
    }),
    person("u-pierre", "Pierre", "Leclerc", "instructor", ago(520), ago(3), {
      location: "Bordeaux",
      bio: "Développeur front-end et contributeur open source.",
    }),
    person("u-claire", "Claire", "Moreau", "instructor", ago(480), ago(5), {
      location: "Lille",
      bio: "Consultante en marketing digital.",
    }),
    person("u-antoine", "Antoine", "Dubois", "instructor", ago(400), ago(2), {
      location: "Toulouse",
      bio: "Architecte cloud certifié AWS.",
    }),
    person("u-marc", "Marc", "Lefebvre", "instructor", ago(800), ago(9), {
      location: "Rennes",
      bio: "Développeur JavaScript depuis 2008.",
    }),
    person("u-anne", "Anne", "Richard", "instructor", ago(650), ago(6), {
      location: "Strasbourg",
      bio: "Docteure en sécurité informatique.",
    }),
    person("u-camille", "Camille", "Laurent", "admin", ago(900), ago(0, 8), {
      location: "Paris",
      bio: "Responsable de la plateforme LearnHub.",
    }),
  ];

  const synthetic: User[] = [];
  for (let i = 0; i < 48; i++) {
    // Davantage d'inscriptions récentes : la plateforme grandit.
    const joinedDaysAgo = Math.floor(Math.pow(rand(), 1.6) * 240) + 1;
    const lastActive = Math.max(0, Math.floor(rand() * Math.min(joinedDaysAgo, 45)));
    const first = FIRST_NAMES[i % FIRST_NAMES.length];
    const last = LAST_NAMES[Math.floor(rand() * LAST_NAMES.length)];
    synthetic.push(
      person(
        `u-l${String(i + 1).padStart(2, "0")}`,
        first,
        last,
        "learner",
        ago(joinedDaysAgo),
        ago(lastActive),
        {
          location: CITIES[i % CITIES.length],
          status: i % 23 === 7 ? "suspended" : "active",
        },
      ),
    );
  }
  users.push(...synthetic);

  // ---------- Cours ----------
  const courses: Course[] = [];
  const modules: Module[] = [];
  const lessons: Lesson[] = [];
  for (const def of COURSE_DEFS) {
    const built = buildCourse(def, now);
    courses.push(built.course);
    modules.push(...built.modules);
    lessons.push(...built.lessons);
  }
  const lessonIdsOf = (courseId: string) =>
    modules.filter((m) => m.courseId === courseId).flatMap((m) => m.lessonIds);

  // ---------- Inscriptions, paiements, certificats ----------
  const enrollments: Enrollment[] = [];
  const payments: Payment[] = [];
  const certificates: Certificate[] = [];
  let certSeq = 1;

  const enroll = (
    userId: string,
    courseId: string,
    enrolledAt: Date,
    doneCount: number,
    lastActivity: Date,
  ) => {
    const ids = lessonIdsOf(courseId);
    const completed = ids.slice(0, Math.min(doneCount, ids.length));
    const isDone = completed.length === ids.length;
    const completedAt = isDone ? lastActivity.toISOString() : undefined;
    enrollments.push({
      id: `e-${userId}-${courseId}`,
      userId,
      courseId,
      enrolledAt: enrolledAt.toISOString(),
      completedLessonIds: completed,
      lastLessonId: completed[completed.length - 1],
      lastActivityAt: lastActivity.toISOString(),
      completedAt,
    });
    const course = courses.find((c) => c.id === courseId);
    if (course?.priceEur) {
      payments.push({
        id: `p-${userId}-${courseId}`,
        userId,
        courseId,
        amountEur: course.priceEur,
        paidAt: enrolledAt.toISOString(),
      });
    }
    if (isDone) {
      certificates.push({
        id: `cert-${userId}-${courseId}`,
        userId,
        courseId,
        issuedAt: completedAt as string,
        code: certificateCode(new Date(completedAt as string).getFullYear(), certSeq++),
      });
    }
  };

  // Marie : 3 cours en cours, 2 terminés.
  enroll("u-marie", "javascript-moderne", ago(300), 99, ago(95));
  enroll("u-marie", "cybersecurite-intro", ago(150), 99, ago(70));
  enroll("u-marie", "python-data-science", ago(60), 7, ago(0, 9));
  enroll("u-marie", "ux-ui-moderne", ago(40), 5, ago(2));
  enroll("u-marie", "react-typescript", ago(12), 2, ago(4));

  const published = courses.filter((c) => c.status === "published");
  for (const u of synthetic) {
    const joined = new Date(u.joinedAt).getTime();
    const count = 1 + Math.floor(rand() * 3);
    const chosen = new Set<string>();
    while (chosen.size < count) chosen.add(published[Math.floor(rand() * published.length)].id);
    for (const courseId of chosen) {
      const span = Math.max(1, (now.getTime() - joined) / DAY);
      const enrolledAt = new Date(joined + rand() * span * 0.6 * DAY);
      const total = lessonIdsOf(courseId).length;
      const r = rand();
      const done = r < 0.22 ? total : Math.floor(rand() * total);
      const lastActivity = new Date(
        Math.min(now.getTime(), enrolledAt.getTime() + rand() * (now.getTime() - enrolledAt.getTime())),
      );
      enroll(u.id, courseId, enrolledAt, done, lastActivity);
    }
  }

  // ---------- Activité de Marie (série de 7 jours, historique sur 6 mois) ----------
  const activity: ActivityEntry[] = [];
  for (let d = 180; d >= 0; d--) {
    const inStreak = d <= 6;
    const gap = d === 7;
    const active = inStreak || (!gap && rand() < 0.45);
    if (!active) continue;
    // Intensité croissante sur la période : la reconversion prend de l'ampleur.
    const minutes = Math.round(15 + rand() * 40 + (180 - d) * 0.25);
    activity.push({ userId: "u-marie", date: dayKey(ago(d)), minutes });
  }

  // ---------- Commentaires ----------
  const comments: Comment[] = [];
  const commenters = synthetic.slice(0, 12);
  let commentSeq = 1;
  for (const courseId of ["python-data-science", "ux-ui-moderne", "react-typescript"]) {
    for (const lesson of lessons.filter((l) => l.courseId === courseId && l.type !== "quiz")) {
      const n = Math.floor(rand() * 4);
      for (let i = 0; i < n; i++) {
        const author = commenters[Math.floor(rand() * commenters.length)];
        comments.push({
          id: `c-${commentSeq++}`,
          lessonId: lesson.id,
          authorId: author.id,
          body: COMMENT_BODIES[Math.floor(rand() * COMMENT_BODIES.length)],
          createdAt: ago(Math.floor(rand() * 30), 8 + Math.floor(rand() * 12)).toISOString(),
        });
      }
    }
  }
  const firstComment = comments.find((c) => c.lessonId === "python-data-science-m2-l3");
  if (firstComment) {
    comments.push({
      id: `c-${commentSeq++}`,
      lessonId: firstComment.lessonId,
      authorId: "u-jean",
      parentId: firstComment.id,
      body: "Bonne question : la correction détaillée est dans les ressources de la leçon.",
      createdAt: new Date(new Date(firstComment.createdAt).getTime() + 3 * 3600 * 1000).toISOString(),
    });
  }

  // ---------- Avis (extraits : la note et le nombre d'avis affichés restent ceux du cours) ----------
  const reviews: Review[] = [];
  for (const course of courses.filter((c) => c.status === "published")) {
    reviewRatings(course.rating, 6).forEach((rating, i) => {
      const at = ago(3 * i + 1, 10).toISOString();
      reviews.push({
        id: `r-${course.id}-${i + 1}`,
        courseId: course.id,
        userId: synthetic[(i * 7 + course.id.length) % synthetic.length].id,
        rating,
        body: REVIEW_BODIES[rating],
        createdAt: at,
        updatedAt: at,
      });
    });
  }

  // ---------- Notifications ----------
  const marieCert = certificates.find((c) => c.userId === "u-marie" && c.courseId === "cybersecurite-intro");
  const notifications: Notification[] = [
    {
      id: "n-1",
      userId: "u-marie",
      title: "Nouveau cours disponible",
      message: "« Machine learning : les fondamentaux » vient d'être publié.",
      kind: "info",
      read: false,
      createdAt: ago(1, 10).toISOString(),
      link: "/courses/ml-fondamentaux",
    },
    {
      id: "n-2",
      userId: "u-marie",
      title: "Rappel",
      message: "Il vous reste un exercice à terminer dans le module « Structures de contrôle ».",
      kind: "warning",
      read: false,
      createdAt: ago(2, 18).toISOString(),
      link: "/courses/python-data-science/learn/python-data-science-m2-l3",
    },
    {
      id: "n-3",
      userId: "u-marie",
      title: "Certificat obtenu",
      message: "Félicitations ! Votre certificat « Introduction à la cybersécurité » est disponible.",
      kind: "success",
      read: true,
      createdAt: marieCert?.issuedAt ?? ago(70).toISOString(),
      link: marieCert ? `/certificates/${marieCert.id}` : "/certificates",
    },
    {
      id: "n-4",
      userId: "u-jean",
      title: "Cours en révision",
      message: "« Traitement du langage naturel » a été soumis à la modération.",
      kind: "info",
      read: false,
      createdAt: ago(3).toISOString(),
      link: "/studio/courses",
    },
    {
      id: "n-5",
      userId: "u-jean",
      title: "Nouveau commentaire",
      message: "Un apprenant a posé une question sur « Exercice : FizzBuzz revisité ».",
      kind: "info",
      read: false,
      createdAt: ago(1, 15).toISOString(),
      link: "/courses/python-data-science/learn/python-data-science-m2-l3",
    },
    {
      id: "n-6",
      userId: "u-camille",
      title: "Modération en attente",
      message: "1 cours attend votre validation.",
      kind: "warning",
      read: false,
      createdAt: ago(3).toISOString(),
      link: "/studio/moderation",
    },
  ];

  // ---------- Accompagnement : Jean suit Marie et d'autres inscrits, Anne propose le sien à Marie ----------
  const learnersOfJean = synthetic.filter(
    (u) =>
      u.status === "active" &&
      enrollments.some(
        (e) => e.userId === u.id && ["python-data-science", "ml-fondamentaux"].includes(e.courseId),
      ),
  );
  const link = (id: string, tutorId: string, learnerId: string, goal: string, days: number, active = true) =>
    ({
      id,
      tutorId,
      learnerId,
      goal,
      status: active ? "active" : "pending",
      createdAt: ago(days, 9).toISOString(),
      acceptedAt: active ? ago(days - 1, 12).toISOString() : undefined,
    }) satisfies Mentorship;
  const mentorships: Mentorship[] = [
    link("mt-marie", "u-jean", "u-marie", "Être à l'aise avec Python pour décrocher un stage en data", 21),
    link("mt-anne", "u-anne", "u-marie", "Préparer une première certification en sécurité", 1, false),
    ...learnersOfJean
      .slice(0, 2)
      .map((u, i) =>
        link(
          `mt-${u.id}`,
          "u-jean",
          u.id,
          ["Finir le cours avant l'été", "Reprendre les bases"][i],
          14 - i * 5,
        ),
      ),
    ...learnersOfJean
      .slice(2, 3)
      .map((u) => link(`mt-${u.id}`, "u-jean", u.id, "Construire un premier projet", 2, false)),
  ];
  const task = (a: Partial<Assignment> & Pick<Assignment, "id" | "mentorshipId" | "title">): Assignment => ({
    kind: "work",
    instructions: "",
    status: "todo",
    createdAt: ago(5, 10).toISOString(),
    submissions: [],
    ...a,
  });
  const assignments: Assignment[] = [
    task({
      id: "as-fizzbuzz",
      mentorshipId: "mt-marie",
      courseId: "python-data-science",
      lessonId: "python-data-science-m2-l3",
      title: "FizzBuzz, version fonction",
      instructions:
        "Reprenez l'exercice de la leçon et rangez votre code dans une fonction.\nExpliquez en deux phrases ce que cela change.",
      dueOn: dayKey(ago(-3)),
      createdAt: ago(1, 10).toISOString(),
    }),
    task({
      id: "as-nettoyage",
      mentorshipId: "mt-marie",
      courseId: "python-data-science",
      title: "Nettoyer un fichier de ventes",
      instructions: "Supprimez les lignes vides et les doublons, puis comptez les ventes par mois.",
      status: "changes_requested",
      dueOn: dayKey(ago(1)),
      createdAt: ago(8, 10).toISOString(),
      submissions: [
        {
          id: "sb-1",
          body: "J'ai supprimé les lignes vides avec dropna(), et j'obtiens 214 ventes sur l'année.",
          createdAt: ago(4, 18).toISOString(),
          decision: "changes_requested",
          feedback: "Bon début ! Il reste des doublons : regardez du côté de drop_duplicates().",
          reviewedAt: ago(3, 9).toISOString(),
        },
      ],
    }),
    task({
      id: "as-lecture",
      mentorshipId: "mt-marie",
      kind: "check",
      title: "Relire vos notes sur les boucles",
      createdAt: ago(2, 10).toISOString(),
    }),
    task({
      id: "as-variables",
      mentorshipId: "mt-marie",
      courseId: "python-data-science",
      title: "Présenter les types de variables",
      instructions: "Un exemple par type, avec vos mots.",
      status: "done",
      dueOn: dayKey(ago(12)),
      createdAt: ago(18, 10).toISOString(),
      submissions: [
        {
          id: "sb-2",
          body: "Entier : 3, décimal : 3.5, texte : « trois », booléen : vrai ou faux.",
          createdAt: ago(14, 19).toISOString(),
          decision: "approved",
          feedback: "Très clair, bravo.",
          reviewedAt: ago(13, 9).toISOString(),
        },
      ],
    }),
    ...learnersOfJean.slice(0, 1).map((u) =>
      task({
        id: "as-graphique",
        mentorshipId: `mt-${u.id}`,
        title: "Tracer un premier graphique",
        instructions: "Choisissez un jeu de données qui vous plaît.",
        status: "submitted",
        dueOn: dayKey(ago(-1)),
        submissions: [
          {
            id: "sb-3",
            body: "Voici l'évolution des températures de ma ville sur dix ans, avec une courbe par saison.",
            createdAt: ago(1, 20).toISOString(),
            feedback: "",
          },
        ],
      }),
    ),
  ];

  /** Créneau à heure ronde, `days` jours après aujourd'hui. */
  const slot = (days: number, hours: number, minutes = 0) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hours, minutes);
    return d.toISOString();
  };
  const meeting = (
    a: Pick<Appointment, "id" | "mentorshipId" | "title" | "startsAt"> & Partial<Appointment>,
  ): Appointment => ({
    proposedBy: "tutor",
    durationMinutes: 30,
    status: "confirmed",
    createdAt: slot(-6, 9),
    ...a,
  });
  const appointments: Appointment[] = [
    meeting({
      id: "rv-debut",
      mentorshipId: "mt-marie",
      title: "Faire connaissance et fixer l'objectif",
      startsAt: slot(-6, 18),
      createdAt: slot(-9, 9),
    }),
    meeting({
      id: "rv-point",
      mentorshipId: "mt-marie",
      title: "Point sur le nettoyage de données",
      startsAt: slot(2, 18),
      durationMinutes: 45,
      meetingUrl: "https://visio.example.org/jean-et-marie",
    }),
    meeting({
      id: "rv-projet",
      mentorshipId: "mt-marie",
      title: "Choisir un premier projet",
      startsAt: slot(6, 12, 30),
      status: "proposed",
      createdAt: slot(-1, 9),
    }),
    ...learnersOfJean.slice(0, 1).map((u) =>
      meeting({
        id: "rv-graphique",
        mentorshipId: `mt-${u.id}`,
        title: "Relire mon graphique ensemble",
        startsAt: slot(3, 17),
        proposedBy: "learner",
        status: "proposed",
        createdAt: slot(-1, 20),
      }),
    ),
  ];

  const say = (
    id: string,
    mentorshipId: string,
    sender: MentorshipMessage["sender"],
    createdAt: string,
    body: string,
  ): MentorshipMessage => ({ id, mentorshipId, sender, createdAt, body });
  const messages: MentorshipMessage[] = [
    say("ms-1", "mt-marie", "tutor", slot(-6, 19), "Ravi de vous accompagner, Marie. On vise le stage !"),
    say(
      "ms-2",
      "mt-marie",
      "learner",
      slot(-6, 19, 20),
      "Merci Jean. Par quoi me conseillez-vous de commencer ?",
    ),
    say(
      "ms-3",
      "mt-marie",
      "tutor",
      slot(-6, 19, 25),
      "Par le nettoyage de données : c'est ce qu'on vous demandera en premier.\nJe vous prépare un devoir.",
    ),
    say("ms-4", "mt-marie", "learner", slot(-3, 21), "Je bloque sur les doublons, je regarde vos retours."),
    say("ms-5", "mt-marie", "tutor", slot(-1, 9), "Bonne piste. On en parle à notre rendez-vous ?"),
    ...learnersOfJean
      .slice(0, 1)
      .flatMap((u) => [
        say("ms-6", `mt-${u.id}`, "tutor", slot(-2, 10), "Votre graphique avance ?"),
        say("ms-7", `mt-${u.id}`, "learner", slot(-1, 20, 5), "Oui, je viens de le rendre !"),
      ]),
    ...learnersOfJean
      .slice(1, 2)
      .flatMap((u) => [
        say("ms-8", `mt-${u.id}`, "learner", slot(-4, 18), "Vos devoirs sont nuls, comme vos cours."),
        say("ms-9", `mt-${u.id}`, "learner", slot(-4, 18, 10), "Pardon, j'étais énervé."),
      ]),
  ];
  const messageReports: MessageReport[] = messages
    .filter((m) => m.id === "ms-8")
    .map((m) => ({
      id: "rp-1",
      messageId: m.id,
      reason: "Ton agressif, je préfère vous prévenir.",
      messageBody: m.body,
      createdAt: slot(-3, 9),
      status: "open",
    }));
  for (const link of mentorships) {
    if (link.status !== "active") continue;
    link.tutorReadAt = link.id === "mt-marie" ? slot(-3, 21) : slot(-3, 9);
    link.learnerReadAt = slot(-3, 21);
  }

  return {
    version: DB_VERSION,
    users,
    courses,
    modules,
    lessons,
    enrollments,
    certificates,
    comments,
    reviews,
    notifications,
    activity,
    payments,
    audit: [],
    mentorships,
    assignments,
    appointments,
    messages,
    messageReports,
  };
}
