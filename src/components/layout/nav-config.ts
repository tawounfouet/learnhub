import {
  Award,
  BarChart3,
  BookOpen,
  CreditCard,
  FileText,
  Flag,
  GraduationCap,
  Handshake,
  HelpCircle,
  LayoutDashboard,
  LineChart,
  Settings,
  MessageSquareWarning,
  ScrollText,
  ShieldCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { Role } from "@/domain/types";

export interface NavItem {
  icon: LucideIcon;
  label: string;
  to: string;
  /** Actif uniquement sur l'URL exacte (tableaux de bord). */
  end?: boolean;
}

/** Groupe de liens de la barre latérale ; le premier groupe porte le nom de l'espace. */
export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS_BY_ROLE: Record<Role, NavGroup[]> = {
  learner: [
    {
      label: "Espace apprenant",
      items: [
        { icon: LayoutDashboard, label: "Tableau de bord", to: "/", end: true },
        { icon: BookOpen, label: "Mes cours", to: "/my-courses" },
        { icon: GraduationCap, label: "Catalogue", to: "/catalog" },
        { icon: Award, label: "Certificats", to: "/certificates" },
        { icon: Handshake, label: "Accompagnement", to: "/mentoring" },
      ],
    },
  ],
  instructor: [
    {
      label: "Studio",
      items: [
        { icon: LayoutDashboard, label: "Tableau de bord", to: "/studio", end: true },
        { icon: BookOpen, label: "Cours", to: "/studio/courses" },
        { icon: FileText, label: "Leçons", to: "/studio/lessons" },
      ],
    },
    {
      label: "Suivi",
      items: [
        { icon: Users, label: "Apprenants", to: "/studio/students" },
        { icon: Handshake, label: "Accompagnement", to: "/studio/mentoring" },
        { icon: LineChart, label: "Statistiques", to: "/studio/analytics" },
      ],
    },
  ],
  admin: [
    {
      label: "Studio",
      items: [
        { icon: LayoutDashboard, label: "Tableau de bord", to: "/studio", end: true },
        { icon: BookOpen, label: "Cours", to: "/studio/courses" },
        { icon: FileText, label: "Leçons", to: "/studio/lessons" },
        { icon: ShieldCheck, label: "Modération", to: "/studio/moderation" },
      ],
    },
    {
      label: "Communauté",
      items: [
        { icon: Users, label: "Utilisateurs", to: "/studio/users" },
        { icon: MessageSquareWarning, label: "Avis", to: "/studio/reviews" },
        { icon: Flag, label: "Messages signalés", to: "/studio/message-reports" },
      ],
    },
    {
      label: "Ventes",
      items: [
        { icon: CreditCard, label: "Paiements", to: "/studio/payments" },
        { icon: BarChart3, label: "Rapports", to: "/studio/reports" },
      ],
    },
    {
      label: "Système",
      items: [{ icon: ScrollText, label: "Journal d'audit", to: "/studio/audit" }],
    },
  ],
};

/** Liste à plat (palette de commandes). */
export const NAV_BY_ROLE: Record<Role, NavItem[]> = {
  learner: NAV_GROUPS_BY_ROLE.learner.flatMap((g) => g.items),
  instructor: NAV_GROUPS_BY_ROLE.instructor.flatMap((g) => g.items),
  admin: NAV_GROUPS_BY_ROLE.admin.flatMap((g) => g.items),
};

export const SECONDARY_NAV: NavItem[] = [
  { icon: Settings, label: "Paramètres", to: "/settings" },
  { icon: HelpCircle, label: "Aide", to: "/help" },
];
