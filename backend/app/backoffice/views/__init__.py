"""Toutes les vues du back-office, dans l'ordre du menu (docs/BACKOFFICE.md, section 8)."""

from app.backoffice.views.accounts import EmailTokenAdmin, SessionAdmin, UserAdmin
from app.backoffice.views.catalog import (
    CourseAdmin,
    LessonAdmin,
    MediaUploadAdmin,
    ModuleAdmin,
    QuizQuestionAdmin,
    ResourceAdmin,
    VideoAdmin,
)
from app.backoffice.views.learning import (
    ActivityDailyAdmin,
    CertificateAdmin,
    CommentAdmin,
    EnrollmentAdmin,
    LessonProgressAdmin,
    ReviewAdmin,
)
from app.backoffice.views.mentoring import (
    AppointmentAdmin,
    AssignmentAdmin,
    AssignmentSubmissionAdmin,
    MentorshipAdmin,
    MentorshipMessageAdmin,
    MessageReportAdmin,
)
from app.backoffice.views.money import PaymentAdmin
from app.backoffice.views.operations import (
    AuditLogAdmin,
    JobsPage,
    NotificationAdmin,
    OutboxAdmin,
    RateLimitsPage,
    ReminderAdmin,
    StorageGarbageAdmin,
)

ALL_VIEWS = [
    UserAdmin,
    SessionAdmin,
    EmailTokenAdmin,
    CourseAdmin,
    ModuleAdmin,
    LessonAdmin,
    QuizQuestionAdmin,
    ResourceAdmin,
    VideoAdmin,
    MediaUploadAdmin,
    EnrollmentAdmin,
    LessonProgressAdmin,
    ActivityDailyAdmin,
    CertificateAdmin,
    ReviewAdmin,
    CommentAdmin,
    MentorshipAdmin,
    AssignmentAdmin,
    AssignmentSubmissionAdmin,
    AppointmentAdmin,
    MentorshipMessageAdmin,
    MessageReportAdmin,
    PaymentAdmin,
    NotificationAdmin,
    ReminderAdmin,
    OutboxAdmin,
    AuditLogAdmin,
    StorageGarbageAdmin,
]
ALL_PAGES = [JobsPage, RateLimitsPage]
