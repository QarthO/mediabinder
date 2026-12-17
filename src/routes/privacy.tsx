import { createFileRoute } from "@tanstack/react-router"
import { Brand } from "@/components/brand"

export const Route = createFileRoute("/privacy")({ component: Privacy })
function Privacy() {
  return (
    <main className="privacy-page">
      <a href="/" aria-label="MediaBinder home">
        <Brand />
      </a>
      <h1>Privacy</h1>
      <p>
        MediaBinder is a private media library. This notice describes the
        instance at rien.cloud.
      </p>
      <h2>What we access and store</h2>
      <p>
        Google sign-in provides your name, email address, and profile image. We
        store account and session information so you can switch between
        signed-in accounts. Google sign-in does not request Drive access.
      </p>
      <p>
        The sync service account reads folders shared with it. We compare the
        folder owner’s email with the verified Google account and scan the
        folder and its subfolders. We store file identifiers, names, dates,
        sizes, dimensions, folder relationships, and the tags, sets, and post
        links you enter in the application database.
      </p>
      <h2>Folder invitations</h2>
      <p>
        Owners can invite a Google account to view and download media, including
        items in subfolders. We store the invited address to match it to a
        verified Google account. Removing a viewer stops new access through that
        invitation. Copies already saved on a device can remain there.
      </p>
      <h2>Media activity</h2>
      <p>
        Folder owners can see your account email, the item name and the time
        when you start a download in MediaBinder, view a photo or play a video.
        Views and plays count after more than two seconds with the item visible
        and uncensored. Repeat visits, replays and downloads count separately.
        Unlinking the folder deletes its activity history.
      </p>
      <h2>Notifications</h2>
      <p>
        We store folder activity, delivery preferences and read status. Resend
        receives your email address and message when email delivery is enabled.
        If you turn on push, we store an encrypted browser subscription and send
        a generic alert through your browser’s push service. The alert contains
        no media, folder names or account details. You can change delivery
        preferences and disable push on this device in Settings. Clearing the
        inbox hides events from view.
      </p>
      <h2>Shared catalog</h2>
      <p>
        Identical file contents share a catalog entry across this instance,
        including across different users and folders. People who independently
        link an identical file or the same Drive file can see and edit its
        display name, tags, sets, and post links. Only media available through
        your linked or invited folders is shown and another user’s private
        folder identifiers and inaccessible set members are not included. Treat
        catalog metadata as shared with other users who have the same content.
      </p>
      <h2>Previews and automatic sync</h2>
      <p>
        Images and videos are transmitted through the application server for
        authenticated previews. Original media stays in Google Drive. Thumbnails
        are temporarily cached in server memory and may be cached by your
        browser. Google notifications let the server refresh your library while
        you are away.
      </p>
      <h2>How information is used</h2>
      <p>
        Information is used to sign you in, organize your library, show
        previews, and synchronize linked folders. MediaBinder has no advertising
        or social-platform integration; adding a post link does not send your
        media to that platform. Hosting and database infrastructure process
        information needed to run the service. Operational logs may contain
        request timing, errors, and technical identifiers.
      </p>
      <p>
        MediaBinder does not sell your Google user data or use it to train AI
        models. Its use and transfer of information received from Google APIs
        adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>
      <h2>Retention and your choices</h2>
      <p>
        Library metadata remains stored until it is deleted by the instance
        administrator. Unlinking a folder hides its media from the active
        library and preserves existing metadata. It does not delete originals in
        Drive. Remove the sync address from the folder’s Drive sharing settings
        to revoke service account access. The next sync checks for that change.
      </p>
      <p>
        For questions or to request deletion of your account and stored
        application data, contact{" "}
        <a href="mailto:qartho@gmail.com">qartho@gmail.com</a>.
      </p>
      <a href="/">Back to MediaBinder</a>
    </main>
  )
}
