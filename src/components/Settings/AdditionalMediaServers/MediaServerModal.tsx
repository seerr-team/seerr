import Modal from '@app/components/Common/Modal';
import SensitiveInput from '@app/components/Common/SensitiveInput';
import useToasts from '@app/hooks/useToasts';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import { isValidURL } from '@app/utils/urlValidationHelper';
import { Transition } from '@headlessui/react';
import { MediaServerType, ServerType } from '@server/constants/server';
import type { AdditionalMediaServer } from '@server/lib/settings';
import axios from 'axios';
import { Field, Formik } from 'formik';
import { useIntl } from 'react-intl';
import * as Yup from 'yup';

const messages = defineMessages(
  'components.Settings.AdditionalMediaServers.MediaServerModal',
  {
    createServer: 'Add Media Server',
    editServer: 'Edit Media Server',
    serverType: 'Server Type',
    hostname: 'Hostname or IP Address',
    port: 'Port',
    ssl: 'Use SSL',
    urlBase: 'URL Base',
    externalUrl: 'External URL',
    externalUrlTip: 'Used for the play buttons on media pages',
    webAppUrl: 'Web App URL',
    webAppUrlTip:
      'Optionally direct users to the web app on this server instead of the one hosted by Plex',
    apiKey: 'API Key',
    plexToken: 'Plex Token',
    plexTokenTip:
      "Leave empty if this server belongs to the Seerr owner's Plex account",
    validationHostnameRequired:
      'You must provide a valid hostname or IP address',
    validationPortRequired: 'You must provide a valid port number',
    validationApiKeyRequired: 'You must provide an API key',
    validationPlexTokenRequired: 'You must provide a Plex token',
    validationUrl: 'You must provide a valid URL',
    validationUrlTrailingSlash: 'URL must not end in a trailing slash',
    validationUrlBaseLeadingSlash: 'URL base must have a leading slash',
    validationUrlBaseTrailingSlash: 'URL base must not end in a trailing slash',
    toastSaveSuccess: '{serverName} saved successfully!',
    toastConnectionFailure:
      'Failed to connect to the media server. Check its address and credentials.',
    toastDuplicate: 'This media server is already configured.',
  }
);

const defaultPort = (type: MediaServerType) =>
  type === MediaServerType.PLEX ? 32400 : 8096;

interface MediaServerModalProps {
  server: AdditionalMediaServer | null;
  /** Without a Plex account on Seerr there is no token to fall back to */
  isPlexTokenRequired: boolean;
  onClose: () => void;
  onSave: () => void;
}

const MediaServerModal = ({
  server,
  isPlexTokenRequired,
  onClose,
  onSave,
}: MediaServerModalProps) => {
  const intl = useIntl();
  const { addToast } = useToasts();

  const MediaServerSchema = Yup.object().shape({
    hostname: Yup.string()
      .trim()
      .required(intl.formatMessage(messages.validationHostnameRequired)),
    port: Yup.number()
      .typeError(intl.formatMessage(messages.validationPortRequired))
      .integer(intl.formatMessage(messages.validationPortRequired))
      .min(1, intl.formatMessage(messages.validationPortRequired))
      .max(65535, intl.formatMessage(messages.validationPortRequired))
      .required(intl.formatMessage(messages.validationPortRequired)),
    token: Yup.string().when('type', ([type], schema) =>
      Number(type) !== MediaServerType.PLEX
        ? schema.required(intl.formatMessage(messages.validationApiKeyRequired))
        : isPlexTokenRequired
          ? schema.required(
              intl.formatMessage(messages.validationPlexTokenRequired)
            )
          : schema
    ),
    urlBase: Yup.string()
      .test(
        'leading-slash',
        intl.formatMessage(messages.validationUrlBaseLeadingSlash),
        (value) => !value || value.startsWith('/')
      )
      .test(
        'trailing-slash',
        intl.formatMessage(messages.validationUrlBaseTrailingSlash),
        (value) => !value || !value.endsWith('/')
      ),
    externalUrl: Yup.string()
      .test('valid-url', intl.formatMessage(messages.validationUrl), isValidURL)
      .test(
        'no-trailing-slash',
        intl.formatMessage(messages.validationUrlTrailingSlash),
        (value) => !value || !value.endsWith('/')
      ),
  });

  return (
    <Transition
      as="div"
      appear
      show
      enter="transition-opacity ease-in-out duration-300"
      enterFrom="opacity-0"
      enterTo="opacity-100"
      leave="transition-opacity ease-in-out duration-300"
      leaveFrom="opacity-100"
      leaveTo="opacity-0"
    >
      <Formik
        initialValues={{
          type: server?.type ?? MediaServerType.JELLYFIN,
          hostname: server?.ip ?? '',
          port: server?.port ?? defaultPort(MediaServerType.JELLYFIN),
          useSsl: server?.useSsl ?? false,
          urlBase: server?.urlBase ?? '',
          externalUrl: server?.externalUrl ?? '',
          token: server?.token ?? '',
        }}
        validationSchema={MediaServerSchema}
        onSubmit={async (values) => {
          const submission = {
            type: Number(values.type),
            ip: values.hostname.trim(),
            port: Number(values.port),
            useSsl: values.useSsl,
            urlBase:
              Number(values.type) === MediaServerType.PLEX
                ? ''
                : values.urlBase,
            externalUrl: values.externalUrl,
            token: values.token,
          };

          try {
            const { data } = server
              ? await axios.put<AdditionalMediaServer>(
                  `/api/v1/settings/mediaservers/${server.id}`,
                  submission
                )
              : await axios.post<AdditionalMediaServer>(
                  '/api/v1/settings/mediaservers',
                  submission
                );

            addToast(
              intl.formatMessage(messages.toastSaveSuccess, {
                serverName: data.name,
              }),
              { appearance: 'success', autoDismiss: true }
            );
            onSave();
          } catch (e) {
            addToast(
              intl.formatMessage(
                e?.response?.status === 409
                  ? messages.toastDuplicate
                  : messages.toastConnectionFailure
              ),
              { appearance: 'error', autoDismiss: true }
            );
          }
        }}
      >
        {({
          errors,
          touched,
          values,
          handleSubmit,
          setFieldValue,
          isSubmitting,
          isValid,
        }) => {
          const isPlex = Number(values.type) === MediaServerType.PLEX;
          const isTokenRequired = !isPlex || isPlexTokenRequired;

          return (
            <Modal
              onCancel={onClose}
              okButtonType="primary"
              okText={
                isSubmitting
                  ? intl.formatMessage(globalMessages.saving)
                  : intl.formatMessage(globalMessages.save)
              }
              okDisabled={isSubmitting || !isValid}
              onOk={() => handleSubmit()}
              title={intl.formatMessage(
                server ? messages.editServer : messages.createServer
              )}
            >
              <div className="mb-6">
                <div className="form-row">
                  <label htmlFor="mediaServerType" className="text-label">
                    {intl.formatMessage(messages.serverType)}
                  </label>
                  <div className="form-input-area">
                    <div className="form-input-field">
                      <Field
                        as="select"
                        id="mediaServerType"
                        name="type"
                        disabled={!!server}
                        onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                          const type = Number(e.target.value);

                          if (
                            Number(values.port) ===
                            defaultPort(Number(values.type))
                          ) {
                            setFieldValue('port', defaultPort(type));
                          }
                          setFieldValue('type', type);
                        }}
                      >
                        <option value={MediaServerType.PLEX}>
                          {ServerType.PLEX}
                        </option>
                        <option value={MediaServerType.JELLYFIN}>
                          {ServerType.JELLYFIN}
                        </option>
                        <option value={MediaServerType.EMBY}>
                          {ServerType.EMBY}
                        </option>
                      </Field>
                    </div>
                  </div>
                </div>
                <div className="form-row">
                  <label htmlFor="mediaServerHostname" className="text-label">
                    {intl.formatMessage(messages.hostname)}
                    <span className="label-required">*</span>
                  </label>
                  <div className="form-input-area">
                    <div className="form-input-field">
                      <span className="protocol">
                        {values.useSsl ? 'https://' : 'http://'}
                      </span>
                      <Field
                        type="text"
                        inputMode="url"
                        id="mediaServerHostname"
                        name="hostname"
                        className="rounded-r-only"
                      />
                    </div>
                    {errors.hostname && touched.hostname && (
                      <div className="error">{errors.hostname}</div>
                    )}
                  </div>
                </div>
                <div className="form-row">
                  <label htmlFor="mediaServerPort" className="text-label">
                    {intl.formatMessage(messages.port)}
                    <span className="label-required">*</span>
                  </label>
                  <div className="form-input-area">
                    <Field
                      type="text"
                      inputMode="numeric"
                      id="mediaServerPort"
                      name="port"
                      className="short"
                    />
                    {errors.port && touched.port && (
                      <div className="error">{errors.port}</div>
                    )}
                  </div>
                </div>
                <div className="form-row">
                  <label htmlFor="mediaServerUseSsl" className="checkbox-label">
                    {intl.formatMessage(messages.ssl)}
                  </label>
                  <div className="form-input-area">
                    <Field
                      type="checkbox"
                      id="mediaServerUseSsl"
                      name="useSsl"
                    />
                  </div>
                </div>
                <div className="form-row">
                  <label htmlFor="mediaServerToken" className="text-label">
                    {intl.formatMessage(
                      isPlex ? messages.plexToken : messages.apiKey
                    )}
                    {isTokenRequired ? (
                      <span className="label-required">*</span>
                    ) : (
                      <span className="label-tip">
                        {intl.formatMessage(messages.plexTokenTip)}
                      </span>
                    )}
                  </label>
                  <div className="form-input-area">
                    <div className="form-input-field">
                      <SensitiveInput
                        as="field"
                        id="mediaServerToken"
                        name="token"
                      />
                    </div>
                    {errors.token && touched.token && (
                      <div className="error">{errors.token}</div>
                    )}
                  </div>
                </div>
                {!isPlex && (
                  <div className="form-row">
                    <label htmlFor="mediaServerUrlBase" className="text-label">
                      {intl.formatMessage(messages.urlBase)}
                    </label>
                    <div className="form-input-area">
                      <div className="form-input-field">
                        <Field
                          type="text"
                          inputMode="url"
                          id="mediaServerUrlBase"
                          name="urlBase"
                        />
                      </div>
                      {errors.urlBase && touched.urlBase && (
                        <div className="error">{errors.urlBase}</div>
                      )}
                    </div>
                  </div>
                )}
                <div className="form-row">
                  <label
                    htmlFor="mediaServerExternalUrl"
                    className="text-label"
                  >
                    {intl.formatMessage(
                      isPlex ? messages.webAppUrl : messages.externalUrl
                    )}
                    <span className="label-tip">
                      {intl.formatMessage(
                        isPlex ? messages.webAppUrlTip : messages.externalUrlTip
                      )}
                    </span>
                  </label>
                  <div className="form-input-area">
                    <div className="form-input-field">
                      <Field
                        type="text"
                        inputMode="url"
                        id="mediaServerExternalUrl"
                        name="externalUrl"
                      />
                    </div>
                    {errors.externalUrl && touched.externalUrl && (
                      <div className="error">{errors.externalUrl}</div>
                    )}
                  </div>
                </div>
              </div>
            </Modal>
          );
        }}
      </Formik>
    </Transition>
  );
};

export default MediaServerModal;
