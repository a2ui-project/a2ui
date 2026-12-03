/*
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package com.example.delivery.a2ui.catalog

import android.content.Context
import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.compose.ui.catalog.A2uiBasicCatalogV1
import androidx.annotation.OptIn
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.material3.a2ui.catalog.A2uiAudioPlayerRenderer
import androidx.compose.material3.a2ui.catalog.A2uiImageRenderer
import androidx.compose.material3.a2ui.catalog.A2uiVideoRenderer
import androidx.compose.material3.a2ui.catalog.MaterialA2uiBasicCatalogV1Defaults
import androidx.compose.material3.a2ui.catalog.materialA2uiBasicCatalogV1
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.media3.common.AudioAttributes
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.ExperimentalApi
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.compose.SURFACE_TYPE_TEXTURE_VIEW
import androidx.media3.ui.compose.material3.Player
import androidx.media3.ui.compose.material3.PlayerDefaults
import androidx.media3.ui.compose.material3.buttons.PlayPauseButton
import androidx.media3.ui.compose.material3.indicator.PositionAndDurationText
import androidx.media3.ui.compose.material3.indicator.ProgressSlider
import androidx.media3.ui.compose.state.rememberPlayPauseButtonState
import coil3.compose.AsyncImage
import com.example.delivery.R
import java.io.IOException
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay

fun createCatalog(context: Context): A2uiCatalog {
    val basicCatalog = materialA2uiBasicCatalogV1(
        image = MaterialA2uiBasicCatalogV1Defaults.image(CoilA2uiImageRenderer),
        video = MaterialA2uiBasicCatalogV1Defaults.video(Media3A2uiVideoRenderer),
        audioPlayer = MaterialA2uiBasicCatalogV1Defaults.audioPlayer(Media3A2uiAudioPlayerRenderer),
        functions = A2uiBasicCatalogV1.Functions(context),
        button = BentoButtonComponent,
    )
    return A2uiCatalog(
        catalogId = "https://example.com/catalog/v1",
        functions = basicCatalog.functions + PercentOfFunction,
        components = basicCatalog.components + CountdownComponent,
    )
}

/**
 * Loads images with Coil, the image loading library that the app already uses. For the URL of a
 * Wikipedia article, it loads the article's lead photo.
 */
internal object CoilA2uiImageRenderer : A2uiImageRenderer {
    @Composable
    override fun Image(
        url: String,
        contentDescription: String?,
        contentScale: ContentScale,
        modifier: Modifier,
        onError: (throwable: Throwable?) -> Unit,
    ) {
        val photoUrl =
            produceState<String?>(initialValue = null, url) {
                    value =
                        try {
                            WikipediaPhotos.find(url)
                        } catch (e: IOException) {
                            onError(e)
                            null
                        } catch (e: IllegalArgumentException) {
                            // The agent's link has a stray percent sign, or the answer isn't JSON.
                            onError(e)
                            null
                        }
                }
                .value
        if (photoUrl == null) {
            // Keeps the image's space while the photo is looked up.
            Box(modifier)
        } else {
            AsyncImage(
                model = photoUrl,
                contentDescription = contentDescription,
                modifier = modifier,
                contentScale = contentScale,
                onError = {
                    // The article may have another photo by now: the next time, look it up again.
                    WikipediaPhotos.forget(url)
                    onError(it.result.throwable)
                },
            )
        }
    }
}

/**
 * Plays videos with Media3's ExoPlayer, in Media3's Material 3 player. Its controls hide while the
 * video plays, and tapping the video shows them again.
 */
private object Media3A2uiVideoRenderer : A2uiVideoRenderer {
    private val ControlsTimeout = 3.seconds

    @OptIn(UnstableApi::class, ExperimentalApi::class)
    @Composable
    override fun Video(url: String, modifier: Modifier, onError: (throwable: Throwable?) -> Unit) {
        val player = rememberMediaPlayer(url, onError)
        var showControls by remember { mutableStateOf(true) }
        val isPlaying = !rememberPlayPauseButtonState(player).showPlay
        LaunchedEffect(isPlaying, showControls) {
            if (!isPlaying) {
                showControls = true
            } else if (showControls) {
                delay(ControlsTimeout)
                showControls = false
            }
        }
        Player(
            player = player,
            modifier =
                modifier
                    .fillMaxWidth()
                    .aspectRatio(16f / 9f)
                    .clip(MaterialTheme.shapes.medium)
                    .clickable(
                        interactionSource = null,
                        indication = null,
                        onClickLabel = stringResource(R.string.show_or_hide_controls),
                    ) {
                        showControls = !showControls
                    },
            // Unlike a SurfaceView, a TextureView scrolls and clips with the rest of the chat.
            surfaceType = SURFACE_TYPE_TEXTURE_VIEW,
            showControls = showControls,
            centerControls = { _, visible ->
                // Only the play button: the slider seeks, and there's no other video to skip to.
                PlayerDefaults.CenterControls(
                    player,
                    visible,
                    Modifier.fillMaxWidth(),
                    backSecondary = {},
                    back = {},
                    forward = {},
                    forwardSecondary = {},
                )
            },
        )
    }
}

/**
 * Plays audio with Media3's ExoPlayer, with Media3's Material 3 play button, progress slider and
 * playback time, under the audio's description.
 */
private object Media3A2uiAudioPlayerRenderer : A2uiAudioPlayerRenderer {
    @OptIn(UnstableApi::class)
    @Composable
    override fun AudioPlayer(
        url: String,
        contentDescription: String?,
        modifier: Modifier,
        onError: (throwable: Throwable?) -> Unit,
    ) {
        val player = rememberMediaPlayer(url, onError)
        OutlinedCard(modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.padding(start = 4.dp, end = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PlayPauseButton(player)
                Column(Modifier.weight(1f)) {
                    if (contentDescription != null) {
                        Text(
                            contentDescription,
                            modifier = Modifier.padding(top = 12.dp),
                            style = MaterialTheme.typography.titleSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        ProgressSlider(player, Modifier.weight(1f))
                        PositionAndDurationText(player, Modifier.padding(start = 8.dp))
                    }
                }
            }
        }
    }
}

/**
 * Remembers a Media3 ExoPlayer that's ready to play [url], and passes its playback errors to
 * [onError]. As Media3 recommends, the player only exists while the app is started, so that it
 * doesn't hold on to the decoders in the background, and playback resumes where it left off.
 */
@Composable
private fun rememberMediaPlayer(url: String, onError: (throwable: Throwable?) -> Unit): Player? {
    val context = LocalContext.current
    val currentOnError by rememberUpdatedState(onError)
    var player by remember { mutableStateOf<Player?>(null) }
    var position by rememberSaveable(url) { mutableLongStateOf(0L) }
    LifecycleStartEffect(url) {
        val exoPlayer =
            ExoPlayer.Builder(context)
                // Pauses when another player starts or the headphones are disconnected.
                .setAudioAttributes(AudioAttributes.DEFAULT, /* handleAudioFocus= */ true)
                .setHandleAudioBecomingNoisy(true)
                .build()
        exoPlayer.addListener(
            object : Player.Listener {
                override fun onPlayerError(error: PlaybackException) = currentOnError(error)
            }
        )
        exoPlayer.setMediaItem(MediaItem.fromUri(url), position)
        exoPlayer.prepare()
        player = exoPlayer
        onStopOrDispose {
            position = exoPlayer.currentPosition
            exoPlayer.release()
            player = null
        }
    }
    return player
}
