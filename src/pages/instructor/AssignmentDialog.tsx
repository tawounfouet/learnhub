import { useState } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/mentoring/parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { AssignmentDetailView, MenteeView } from "@/data/api";
import { dayKey } from "@/domain/selectors";
import type { AssignmentKind } from "@/domain/types";
import { useCourse, useSaveAssignment } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";

const NONE = "none";
const KINDS: { value: AssignmentKind; label: string; hint: string }[] = [
  { value: "work", label: "Travail à rendre", hint: "L'élève vous répond, vous corrigez." },
  { value: "check", label: "Case à cocher", hint: "L'élève indique quand c'est fait." },
];

/** Nouveau devoir, ou modification (le type et le cours ne changent plus après la création). */
export function AssignmentDialog({
  mentorshipId,
  learnerName,
  courses = [],
  assignment,
  onClose,
}: {
  mentorshipId: string;
  learnerName: string;
  courses?: MenteeView["courses"];
  assignment?: AssignmentDetailView;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<AssignmentKind>(assignment?.kind ?? "work");
  const [title, setTitle] = useState(assignment?.title ?? "");
  const [instructions, setInstructions] = useState(assignment?.instructions ?? "");
  const [dueOn, setDueOn] = useState(assignment?.dueOn ?? "");
  const [courseId, setCourseId] = useState(NONE);
  const [lessonId, setLessonId] = useState(NONE);
  const save = useSaveAssignment(mentorshipId);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{assignment ? "Modifier le devoir" : "Nouveau devoir"}</DialogTitle>
          <DialogDescription>
            {assignment ? "Possible tant que le travail n'est pas rendu." : `Pour ${learnerName}.`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(
              {
                assignmentId: assignment?.id,
                input: {
                  kind,
                  title,
                  instructions,
                  dueOn: dueOn || undefined,
                  courseId: courseId === NONE ? undefined : courseId,
                  lessonId: lessonId === NONE ? undefined : lessonId,
                },
              },
              {
                onSuccess: () => {
                  toast.success(assignment ? "Devoir modifié" : "Devoir envoyé");
                  onClose();
                },
              },
            );
          }}
        >
          {!assignment && (
            <RadioGroup
              value={kind}
              onValueChange={(v) => setKind(v as AssignmentKind)}
              aria-label="Type de devoir"
              className="grid gap-3 sm:grid-cols-2"
            >
              {KINDS.map((k) => (
                <Label
                  key={k.value}
                  htmlFor={`kind-${k.value}`}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 font-normal has-[:checked]:border-primary has-[:checked]:bg-accent/50"
                >
                  <RadioGroupItem id={`kind-${k.value}`} value={k.value} className="mt-0.5" />
                  <span>
                    <span className="block font-medium">{k.label}</span>
                    <span className="mt-1 block text-sm text-muted-foreground">{k.hint}</span>
                  </span>
                </Label>
              ))}
            </RadioGroup>
          )}
          <div>
            <Label htmlFor="assignment-title">Titre</Label>
            <Input
              id="assignment-title"
              className="mt-1.5"
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="assignment-instructions">Consignes (facultatif)</Label>
            <Textarea
              id="assignment-instructions"
              className="mt-1.5"
              rows={5}
              maxLength={5000}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="assignment-due">Échéance (facultatif)</Label>
            <Input
              id="assignment-due"
              type="date"
              className="mt-1.5"
              // Une échéance déjà dépassée peut rester en place pendant une modification.
              min={assignment?.overdue ? undefined : dayKey(new Date())}
              value={dueOn}
              onChange={(e) => setDueOn(e.target.value)}
            />
          </div>
          {!assignment && courses.length > 0 && (
            <div>
              <Label htmlFor="assignment-course">Cours lié (facultatif)</Label>
              <Select
                value={courseId}
                onValueChange={(v) => {
                  setCourseId(v);
                  setLessonId(NONE);
                }}
              >
                <SelectTrigger id="assignment-course" className="mt-1.5">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Aucun</SelectItem>
                  {courses.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {courseId !== NONE && <LessonSelect courseId={courseId} value={lessonId} onChange={setLessonId} />}
          <FormError id="assignment-error" message={save.isError ? errorMessage(save.error) : undefined} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" disabled={title.trim().length < 3 || save.isPending}>
              {save.isPending ? "Enregistrement…" : assignment ? "Enregistrer" : "Envoyer le devoir"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LessonSelect({
  courseId,
  value,
  onChange,
}: {
  courseId: string;
  value: string;
  onChange: (lessonId: string) => void;
}) {
  const course = useCourse(courseId);
  const lessons = course.data?.modules.flatMap((m) => m.lessons) ?? [];
  return (
    <div>
      <Label htmlFor="assignment-lesson">Leçon liée (facultatif)</Label>
      <Select value={value} onValueChange={onChange} disabled={!lessons.length}>
        <SelectTrigger id="assignment-lesson" className="mt-1.5">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Tout le cours</SelectItem>
          {lessons.map((l) => (
            <SelectItem key={l.id} value={l.id}>
              {l.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FormError
        id="assignment-lesson-error"
        message={course.isError ? "Les leçons n'ont pas pu être chargées." : undefined}
      />
    </div>
  );
}
