# Third-Party Licenses

This file lists all third-party open-source components used in **Journiv**.
Each dependency retains its original license; no ownership is claimed over third-party code.

Journiv’s original source code is licensed separately under the
[**PolyForm Noncommercial License 1.0.0**](./LICENSE.md).

---

## Python Dependencies

| Package                   | License         | Source                                                                                                   |
| ------------------------- | --------------- | -------------------------------------------------------------------------------------------------------- |
| fastapi                   | MIT             | [https://github.com/tiangolo/fastapi](https://github.com/tiangolo/fastapi)                               |
| uvicorn                   | BSD-3-Clause    | [https://github.com/encode/uvicorn](https://github.com/encode/uvicorn)                                   |
| pydantic                  | MIT             | [https://github.com/pydantic/pydantic](https://github.com/pydantic/pydantic)                             |
| sqlmodel                  | MIT             | [https://github.com/tiangolo/sqlmodel](https://github.com/tiangolo/sqlmodel)                             |
| sqlalchemy                | MIT             | [https://github.com/sqlalchemy/sqlalchemy](https://github.com/sqlalchemy/sqlalchemy)                     |
| alembic                   | MIT             | [https://github.com/sqlalchemy/alembic](https://github.com/sqlalchemy/alembic)                           |
| psycopg2-binary           | LGPL-3.0        | [https://github.com/psycopg/psycopg2](https://github.com/psycopg/psycopg2)                               |
| PyJWT                     | MIT             | [https://github.com/jpadilla/pyjwt](https://github.com/jpadilla/pyjwt)                                   |
| cryptography              | Apache-2.0/BSD  | [https://github.com/pyca/cryptography](https://github.com/pyca/cryptography)                             |
| passlib[argon2]           | BSD-2-Clause    | [https://github.com/serge-sans-paille/passlib](https://github.com/serge-sans-paille/passlib)             |
| argon2-cffi               | MIT             | [https://github.com/hynek/argon2_cffi](https://github.com/hynek/argon2_cffi)                             |
| python-multipart          | Apache-2.0      | [https://github.com/Kludex/python-multipart](https://github.com/Kludex/python-multipart)                 |
| pydantic-settings         | MIT             | [https://github.com/pydantic/pydantic-settings](https://github.com/pydantic/pydantic-settings)           |
| python-dotenv             | BSD-3-Clause    | [https://github.com/theskumar/python-dotenv](https://github.com/theskumar/python-dotenv)                 |
| slowapi                   | MIT             | [https://github.com/laurentS/slowapi](https://github.com/laurentS/slowapi)                               |
| Pillow                    | PIL/BSD-style   | [https://python-pillow.org](https://python-pillow.org)                                                   |
| python-magic              | MIT             | [https://github.com/ahupp/python-magic](https://github.com/ahupp/python-magic)                           |
| aiofiles                  | Apache-2.0      | [https://github.com/Tinche/aiofiles](https://github.com/Tinche/aiofiles)                                 |
| ffmpeg-python             | Apache-2.0      | [https://github.com/kkroening/ffmpeg-python](https://github.com/kkroening/ffmpeg-python)                 |
| httpx                     | BSD-3-Clause    | [https://github.com/encode/httpx](https://github.com/encode/httpx)                                       |
| email-validator           | MIT             | [https://github.com/JoshData/python-email-validator](https://github.com/JoshData/python-email-validator) |
| python-dateutil           | BSD-2-Clause    | [https://github.com/dateutil/dateutil](https://github.com/dateutil/dateutil)                             |
| psutil                    | BSD-3-Clause    | [https://github.com/giampaolo/psutil](https://github.com/giampaolo/psutil)                               |
| gunicorn                  | MIT             | [https://github.com/benoitc/gunicorn](https://github.com/benoitc/gunicorn)                               |
| pillow-heif               | BSD-3-Clause    | [https://github.com/bigcat88/pillow_heif](https://github.com/bigcat88/pillow_heif)                       |

### pillow-heif

The Docker image builds pillow-heif (BSD-3-Clause) from source against Debian's `libheif1`, instead
of installing its prebuilt wheels. The prebuilt wheels bundle the x265 encoder (GPL-2.0). Journiv
only reads HEIC/HEIF photos, which Debian's libheif decodes with libde265. Both are LGPL-3.0, and
both are loaded as separate shared libraries that can be replaced. The image build fails if
pillow-heif reports x265 or the venv contains it.

---

## System packages in the Docker image

The Docker image is based on Debian 13 (trixie) and installs its system packages from Debian,
including FFmpeg, libheif (with its libde265 and dav1d decoder plugins) and libde265. Each package
keeps its own license. Its copyright file is in the image at `/usr/share/doc/<package>/copyright`,
and the license texts are in `/usr/share/common-licenses/`. Debian publishes the source of every
package version at [https://sources.debian.org](https://sources.debian.org) and
[https://snapshot.debian.org](https://snapshot.debian.org).

> **FFmpeg Notice:**
> The image includes Debian's `ffmpeg` package (version 7.1 in Debian 13), which is built with
> `--enable-gpl` and is distributed under the **GNU General Public License, version 2 or later**.
> It is not built with `--enable-nonfree`. Journiv runs the `ffmpeg` and `ffprobe` programs as
> separate processes to read media details, make video thumbnails, convert audio and draw audio
> waveforms. It does not link to FFmpeg's libraries. The build's options and license are printed in
> the image build log, and can be checked with `ffmpeg -L` inside a running container.

### Written offer for source code

For at least three years after we distribute a version of the Journiv Docker image, we will give
anyone who asks the complete corresponding source code of the GPL and LGPL software in that version
of the image, including FFmpeg and the libraries it uses, for no more than the cost of providing it.
Ask by opening an issue at [https://github.com/journiv/journiv-app/issues](https://github.com/journiv/journiv-app/issues),
and say exactly which image you have. Tags such as `main` and `latest` move to new builds, so give
the image's digest (`docker image inspect --format '{{index .RepoDigests 0}}' <image>`) and its
platform (`amd64` or `arm64`), or the list of its packages and their exact versions
(`dpkg-query -W` inside a container). A copy of this file is
in the image at `/app/THIRD_PARTY_LICENSES.md`.

---

## Flutter & Dart Dependencies

| Package                        | License      | Source                                                                                             |
| ------------------------------ | ------------ | -------------------------------------------------------------------------------------------------- |
| flutter (SDK)                  | BSD-3-Clause | [https://github.com/flutter/flutter](https://github.com/flutter/flutter)                           |
| cupertino_icons                | MIT          | [https://pub.dev/packages/cupertino_icons](https://pub.dev/packages/cupertino_icons)               |
| google_fonts                   | Apache-2.0   | [https://pub.dev/packages/google_fonts](https://pub.dev/packages/google_fonts)                     |
| flutter_riverpod               | MIT          | [https://pub.dev/packages/flutter_riverpod](https://pub.dev/packages/flutter_riverpod)             |
| riverpod_annotation            | MIT          | [https://pub.dev/packages/riverpod_annotation](https://pub.dev/packages/riverpod_annotation)       |
| go_router                      | BSD-3-Clause | [https://pub.dev/packages/go_router](https://pub.dev/packages/go_router)                           |
| dio                            | MIT          | [https://pub.dev/packages/dio](https://pub.dev/packages/dio)                                       |
| connectivity_plus              | BSD-3-Clause | [https://pub.dev/packages/connectivity_plus](https://pub.dev/packages/connectivity_plus)           |
| shared_preferences             | BSD-3-Clause | [https://pub.dev/packages/shared_preferences](https://pub.dev/packages/shared_preferences)         |
| flutter_secure_storage         | BSD-3-Clause | [https://pub.dev/packages/flutter_secure_storage](https://pub.dev/packages/flutter_secure_storage) |
| image_picker                   | BSD-3-Clause | [https://pub.dev/packages/image_picker](https://pub.dev/packages/image_picker)                     |
| file_picker                    | MIT          | [https://pub.dev/packages/file_picker](https://pub.dev/packages/file_picker)                       |
| cached_network_image           | MIT          | [https://pub.dev/packages/cached_network_image](https://pub.dev/packages/cached_network_image)     |
| video_player                   | BSD-3-Clause | [https://pub.dev/packages/video_player](https://pub.dev/packages/video_player)                     |
| photo_view                     | MIT          | [https://pub.dev/packages/photo_view](https://pub.dev/packages/photo_view)                         |
| audioplayers                   | MIT          | [https://pub.dev/packages/audioplayers](https://pub.dev/packages/audioplayers)                     |
| mime                           | BSD-3-Clause | [https://pub.dev/packages/mime](https://pub.dev/packages/mime)                                     |
| get_thumbnail_video            | MIT          | [https://pub.dev/packages/get_thumbnail_video](https://pub.dev/packages/get_thumbnail_video)       |
| path_provider                  | BSD-3-Clause | [https://pub.dev/packages/path_provider](https://pub.dev/packages/path_provider)                   |
| intl                           | BSD-3-Clause | [https://pub.dev/packages/intl](https://pub.dev/packages/intl)                                     |
| equatable                      | MIT          | [https://pub.dev/packages/equatable](https://pub.dev/packages/equatable)                           |
| dartz                          | MIT          | [https://pub.dev/packages/dartz](https://pub.dev/packages/dartz)                                   |
| freezed_annotation             | MIT          | [https://pub.dev/packages/freezed_annotation](https://pub.dev/packages/freezed_annotation)         |
| json_annotation                | BSD-3-Clause | [https://pub.dev/packages/json_annotation](https://pub.dev/packages/json_annotation)               |
| url_launcher                   | BSD-3-Clause | [https://pub.dev/packages/url_launcher](https://pub.dev/packages/url_launcher)                     |
| package_info_plus              | BSD-3-Clause | [https://pub.dev/packages/package_info_plus](https://pub.dev/packages/package_info_plus)           |
| flutter_timezone               | MIT          | [https://pub.dev/packages/flutter_timezone](https://pub.dev/packages/flutter_timezone)             |
| fl_chart                       | MIT          | [https://pub.dev/packages/fl_chart](https://pub.dev/packages/fl_chart)                             |
| carousel_slider                | MIT          | [https://pub.dev/packages/carousel_slider](https://pub.dev/packages/carousel_slider)               |
| built_value / built_collection | Apache-2.0   | [https://pub.dev/packages/built_value](https://pub.dev/packages/built_value)                       |
| one_of / one_of_serializer     | Apache-2.0   | [https://pub.dev/packages/one_of](https://pub.dev/packages/one_of)                                 |
| http_parser                    | BSD-3-Clause | [https://pub.dev/packages/http_parser](https://pub.dev/packages/http_parser)                       |
| build_runner                   | MIT          | [https://pub.dev/packages/build_runner](https://pub.dev/packages/build_runner)                     |
| freezed                        | MIT          | [https://pub.dev/packages/freezed](https://pub.dev/packages/freezed)                               |
| json_serializable              | MIT          | [https://pub.dev/packages/json_serializable](https://pub.dev/packages/json_serializable)           |
| riverpod_generator             | MIT          | [https://pub.dev/packages/riverpod_generator](https://pub.dev/packages/riverpod_generator)         |
| built_value_generator          | Apache-2.0   | [https://pub.dev/packages/built_value_generator](https://pub.dev/packages/built_value_generator)   |
| mocktail                       | MIT          | [https://pub.dev/packages/mocktail](https://pub.dev/packages/mocktail)                             |
| integration_test               | BSD-3-Clause | [https://pub.dev/packages/integration_test](https://pub.dev/packages/integration_test)             |
| flutter_lints                  | BSD-3-Clause | [https://pub.dev/packages/flutter_lints](https://pub.dev/packages/flutter_lints)                   |

---

## React Frontend Dependencies

Runtime dependencies of the React frontend (`journiv-backend/frontend`).

| Package                    | License      | Source                                                                                                    |
| -------------------------- | ------------ | ------------------------------------------------------------------------------------------------------- |
| @capacitor/app             | MIT          | [https://github.com/ionic-team/capacitor-plugins](https://github.com/ionic-team/capacitor-plugins)     |
| @capacitor/browser         | MIT          | [https://github.com/ionic-team/capacitor-plugins](https://github.com/ionic-team/capacitor-plugins)     |
| @capacitor/core            | MIT          | [https://github.com/ionic-team/capacitor](https://github.com/ionic-team/capacitor)                     |
| @capacitor/file-transfer   | MIT          | [https://github.com/ionic-team/capacitor-file-transfer](https://github.com/ionic-team/capacitor-file-transfer) |
| @capacitor/filesystem      | MIT          | [https://github.com/ionic-team/capacitor-filesystem](https://github.com/ionic-team/capacitor-filesystem) |
| @capacitor/haptics         | MIT          | [https://github.com/ionic-team/capacitor-plugins](https://github.com/ionic-team/capacitor-plugins)     |
| @capacitor/preferences     | MIT          | [https://github.com/ionic-team/capacitor-plugins](https://github.com/ionic-team/capacitor-plugins)     |
| @capacitor/share           | MIT          | [https://github.com/ionic-team/capacitor-plugins](https://github.com/ionic-team/capacitor-plugins)     |
| react / react-dom          | MIT          | [https://github.com/facebook/react](https://github.com/facebook/react)                                 |
| @tanstack/react-query      | MIT          | [https://github.com/TanStack/query](https://github.com/TanStack/query)                                 |
| @tanstack/react-router     | MIT          | [https://github.com/TanStack/router](https://github.com/TanStack/router)                               |
| @tanstack/react-virtual    | MIT          | [https://github.com/TanStack/virtual](https://github.com/TanStack/virtual)                             |
| @base-ui/react             | MIT          | [https://github.com/mui/base-ui](https://github.com/mui/base-ui)                                       |
| quill                      | BSD-3-Clause | [https://github.com/slab/quill](https://github.com/slab/quill)                                         |
| recharts                   | MIT          | [https://github.com/recharts/recharts](https://github.com/recharts/recharts)                           |
| yet-another-react-lightbox | MIT          | [https://github.com/igordanchenko/yet-another-react-lightbox](https://github.com/igordanchenko/yet-another-react-lightbox) |
| maplibre-gl                | BSD-3-Clause | [https://github.com/maplibre/maplibre-gl-js](https://github.com/maplibre/maplibre-gl-js)               |
| lucide-react               | ISC          | [https://github.com/lucide-icons/lucide](https://github.com/lucide-icons/lucide)                       |
| date-fns / date-fns-tz     | MIT          | [https://github.com/date-fns/date-fns](https://github.com/date-fns/date-fns)                           |
| react-day-picker           | MIT          | [https://github.com/gpbl/react-day-picker](https://github.com/gpbl/react-day-picker)                   |
| class-variance-authority   | Apache-2.0   | [https://github.com/joe-bell/cva](https://github.com/joe-bell/cva)                                     |
| clsx                       | MIT          | [https://github.com/lukeed/clsx](https://github.com/lukeed/clsx)                                       |
| tailwind-merge             | MIT          | [https://github.com/dcastil/tailwind-merge](https://github.com/dcastil/tailwind-merge)                 |
| idb                        | ISC          | [https://github.com/jakearchibald/idb](https://github.com/jakearchibald/idb)                           |
| @fontsource-variable/\*    | OFL-1.1      | [https://github.com/fontsource/fontsource](https://github.com/fontsource/fontsource)                   |

---

## Fonts

- **Manrope** — Licensed under the [**SIL Open Font License 1.1**](https://scripts.sil.org/OFL).
  Source: [https://fonts.google.com/specimen/Manrope](https://fonts.google.com/specimen/Manrope)
- **Noto Sans CJK**, **Noto UI fonts** and **Noto Color Emoji** — Installed in the Docker image from Debian for PDF export. Licensed under the [**SIL Open Font License 1.1**](https://scripts.sil.org/OFL).
  Source: [https://github.com/notofonts](https://github.com/notofonts)

---

## Attribution & Compliance

All third-party software, fonts, and media remain the property of their respective authors and are used under the terms of their licenses.
No modifications were made that affect their original licensing.

Journiv’s original code is licensed under the
[**PolyForm Noncommercial License 1.0.0**](./LICENSE.md),
which applies only to original work created by **Swalab Tech**.

If you believe a license notice is missing or incorrect, please contact: [https://github.com/swalabtech](https://github.com/swalabtech)
