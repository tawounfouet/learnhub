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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AppointmentView } from "@/data/api";
import type { MentoringSide } from "@/domain/types";
import { useProposeAppointment, useSetMeetingUrl } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";
import { formatDuration, fromLocalInput, toLocalInput } from "@/lib/format";

const DURATIONS = [15, 30, 45, 60, 90, 120];
const URL_HINT = "Visio, Meet, Teams, Zoom… L'adresse commence par https://.";

function isBadUrl(url: string): boolean {
  return url.trim() !== "" && !/^https:\/\/\S+$/.test(url.trim());
}

/** Personne avec qui prendre rendez-vous : un accompagnement en cours. */
export interface Contact {
  mentorshipId: string;
  name: string;
}

export function ProposeAppointmentDialog({
  side,
  contacts,
  onClose,
}: {
  side: MentoringSide;
  contacts: Contact[];
  onClose: () => void;
}) {
  const [mentorshipId, setMentorshipId] = useState(contacts.length === 1 ? contacts[0].mentorshipId : "");
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [duration, setDuration] = useState("30");
  const [meetingUrl, setMeetingUrl] = useState("");
  const propose = useProposeAppointment(side);
  const startsAt = fromLocalInput(start);
  const badUrl = isBadUrl(meetingUrl);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Proposer un rendez-vous</DialogTitle>
          <DialogDescription>
            {contacts.length === 1
              ? `Avec ${contacts[0].name}, qui pourra confirmer ou décliner.`
              : "La personne pourra confirmer ou décliner."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!startsAt || badUrl) return;
            propose
              .mutateAsync({
                mentorshipId,
                input: { title, startsAt, durationMinutes: Number(duration), meetingUrl },
              })
              .then(
                () => {
                  toast.success("Rendez-vous proposé");
                  onClose();
                },
                () => undefined /* affichée par le formulaire */,
              );
          }}
        >
          {contacts.length > 1 && (
            <div>
              <Label htmlFor="appointment-person">Avec</Label>
              <Select value={mentorshipId} onValueChange={setMentorshipId}>
                <SelectTrigger id="appointment-person" className="mt-1.5">
                  <SelectValue placeholder="Choisir une personne" />
                </SelectTrigger>
                <SelectContent>
                  {contacts.map((c) => (
                    <SelectItem key={c.mentorshipId} value={c.mentorshipId}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label htmlFor="appointment-title">Objet</Label>
            <Input
              id="appointment-title"
              className="mt-1.5"
              maxLength={120}
              placeholder="Point sur le dernier devoir"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
            <div>
              <Label htmlFor="appointment-start">Date et heure</Label>
              <Input
                id="appointment-start"
                type="datetime-local"
                className="mt-1.5"
                min={toLocalInput(new Date().toISOString())}
                value={start}
                onChange={(e) => setStart(e.target.value)}
                aria-describedby="appointment-start-hint"
              />
            </div>
            <div>
              <Label htmlFor="appointment-duration">Durée</Label>
              <Select value={duration} onValueChange={setDuration}>
                <SelectTrigger id="appointment-duration" className="mt-1.5">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DURATIONS.map((d) => (
                    <SelectItem key={d} value={String(d)}>
                      {formatDuration(d)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p id="appointment-start-hint" className="-mt-2 text-sm text-muted-foreground sm:col-span-2">
              À l'heure de votre appareil. Chacun voit l'heure de son propre fuseau.
            </p>
          </div>
          <MeetingUrlField value={meetingUrl} onChange={setMeetingUrl} bad={badUrl} />
          <FormError
            id="appointment-error"
            message={propose.isError ? errorMessage(propose.error) : undefined}
          />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button
              type="submit"
              disabled={!mentorshipId || title.trim().length < 3 || !startsAt || badUrl || propose.isPending}
            >
              {propose.isPending ? "Envoi…" : "Envoyer la proposition"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MeetingUrlField({
  value,
  onChange,
  bad,
}: {
  value: string;
  onChange: (value: string) => void;
  bad: boolean;
}) {
  return (
    <div>
      <Label htmlFor="meeting-url">Lien de visio (facultatif)</Label>
      <Input
        id="meeting-url"
        type="url"
        inputMode="url"
        className="mt-1.5"
        placeholder="https://"
        maxLength={2000}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={bad}
        aria-describedby="meeting-url-hint"
      />
      <p
        id="meeting-url-hint"
        className={bad ? "mt-1.5 text-sm text-destructive-strong" : "mt-1.5 text-sm text-muted-foreground"}
      >
        {bad ? "L'adresse doit commencer par https://." : URL_HINT}
      </p>
    </div>
  );
}

export function MeetingUrlDialog({
  side,
  appointment,
  onClose,
}: {
  side: MentoringSide;
  appointment: AppointmentView;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(appointment.meetingUrl ?? "");
  const save = useSetMeetingUrl(side);
  const bad = isBadUrl(url);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Lien de visio</DialogTitle>
          <DialogDescription>Pour « {appointment.title} ». L'autre personne sera prévenue.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (bad) return;
            save.mutateAsync({ appointmentId: appointment.id, meetingUrl: url }).then(
              () => {
                toast.success(url.trim() ? "Lien enregistré" : "Lien retiré");
                onClose();
              },
              () => undefined /* affichée par le formulaire */,
            );
          }}
        >
          <MeetingUrlField value={url} onChange={setUrl} bad={bad} />
          <FormError id="meeting-url-error" message={save.isError ? errorMessage(save.error) : undefined} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" disabled={bad || save.isPending}>
              {save.isPending ? "Enregistrement…" : "Enregistrer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
